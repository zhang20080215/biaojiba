'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFileSync } = require('child_process');

function checkFfmpeg() {
  try {
    const out = execFileSync('ffmpeg', ['-version'], { encoding: 'utf8', timeout: 5000 });
    return { available: true, version: out.split(/\r?\n/)[0] || 'ffmpeg' };
  } catch {
    return { available: false, version: '' };
  }
}

/**
 * Generates Chinese voiceover WAV using Windows built-in SpeechSynthesizer (zero API cost).
 */
function generateTtsAudio({ text, outputWavPath, rate = 1 }) {
  const cleanText = String(text || '').trim();
  if (!cleanText) throw new Error('配音文本不能为空');

  const tmpTxt = path.join(os.tmpdir(), `promo_tts_${Date.now()}.txt`);
  fs.writeFileSync(tmpTxt, cleanText, 'utf8');

  const psScript = [
    'Add-Type -AssemblyName System.Speech;',
    '$synth = New-Object System.Speech.Synthesis.SpeechSynthesizer;',
    `$synth.Rate = ${Math.max(-5, Math.min(5, Number(rate) || 0))};`,
    '$zh = $synth.GetInstalledVoices() | Where-Object { $_.VoiceInfo.Culture.Name -like "zh*" } | Select-Object -First 1;',
    'if ($zh) { $synth.SelectVoice($zh.VoiceInfo.Name) };',
    `$synth.SetOutputToWaveFile('${outputWavPath.replace(/'/g, "''")}');`,
    `$text = Get-Content -Raw -Encoding UTF8 '${tmpTxt.replace(/'/g, "''")}';`,
    '$synth.Speak($text);',
    '$synth.Dispose();',
  ].join(' ');

  try {
    execFileSync('powershell', ['-NoProfile', '-Command', psScript], {
      timeout: 30000,
      stdio: 'pipe',
    });
  } finally {
    try { fs.unlinkSync(tmpTxt); } catch {}
  }

  if (!fs.existsSync(outputWavPath) || fs.statSync(outputWavPath).size === 0) {
    throw new Error('Windows 本地语音合成未生成有效音频');
  }
  return { outputWavPath };
}

function probeDurationSeconds(filePath) {
  try {
    const out = execFileSync('ffprobe', [
      '-v', 'error',
      '-show_entries', 'format=duration',
      '-of', 'default=noprint_wrappers=1:nokey=1',
      filePath,
    ], { encoding: 'utf8', timeout: 10000 });
    const val = parseFloat(out.trim());
    return Number.isFinite(val) && val > 0 ? val : 0;
  } catch {
    return 0;
  }
}

/**
 * Assembles an array of images (e.g. rendered cards or Gemini/AI Pro images) into a crisp
 * 1080x1920 9:16 vertical MP4 with subtle Ken Burns zoom motion + optional TTS/BGM audio.
 */
function assembleSlideshowVideo({ imagePaths, outputMp4Path, secondsPerSlide = 4, audioPath = '', fps = 30 }) {
  if (!Array.isArray(imagePaths) || imagePaths.length === 0) {
    throw new Error('至少需要 1 张图片才能合成短视频');
  }
  const existingImages = imagePaths.filter((p) => fs.existsSync(p));
  if (existingImages.length === 0) {
    throw new Error('所选图片文件不存在');
  }

  const hasAudio = audioPath && fs.existsSync(audioPath);
  let slideDuration = Number(secondsPerSlide) || 4;
  if (hasAudio) {
    const audioDur = probeDurationSeconds(audioPath);
    if (audioDur > 0) {
      slideDuration = Math.max(2.5, Math.ceil((audioDur + 0.8) / existingImages.length * 10) / 10);
    }
  }

  const framesPerSlide = Math.max(30, Math.round(slideDuration * fps));
  const args = ['-y'];
  for (const img of existingImages) {
    args.push('-loop', '1', '-t', String(slideDuration), '-i', img);
  }
  if (hasAudio) {
    args.push('-i', audioPath);
  } else {
    args.push('-f', 'lavfi', '-i', 'anullsrc=channel_layout=stereo:sample_rate=44100');
  }

  const filterParts = [];
  const concatInputs = [];
  existingImages.forEach((_, idx) => {
    // Normalize each image to 1080x1920 with clean warm pad, then smooth zoom-in
    filterParts.push(
      `[${idx}:v]scale=1080:1920:force_original_aspect_ratio=decrease,` +
      `pad=1080:1920:(ow-iw)/2:(oh-ih)/2:color=#FBF5E6,` +
      `setsar=1,` +
      `zoompan=z='min(zoom+0.0008,1.08)':d=${framesPerSlide}:x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':s=1080x1920:fps=${fps},` +
      `format=yuv420p[v${idx}]`
    );
    concatInputs.push(`[v${idx}]`);
  });

  filterParts.push(`${concatInputs.join('')}concat=n=${existingImages.length}:v=1:a=0[vout]`);

  args.push('-filter_complex', filterParts.join(';'));
  args.push('-map', '[vout]');
  args.push('-map', `${existingImages.length}:a`, '-c:a', 'aac', '-b:a', '128k', '-shortest');

  args.push(
    '-c:v', 'libx264',
    '-preset', 'fast',
    '-crf', '22',
    '-pix_fmt', 'yuv420p',
    '-movflags', '+faststart',
    outputMp4Path
  );

  execFileSync('ffmpeg', args, { timeout: 120000, stdio: 'pipe' });

  if (!fs.existsSync(outputMp4Path)) {
    throw new Error('FFmpeg 未能生成目标 MP4 视频');
  }

  return {
    outputMp4Path,
    durationSeconds: probeDurationSeconds(outputMp4Path) || existingImages.length * slideDuration,
    slideCount: existingImages.length,
  };
}

/**
 * Concatenates multiple video clips (e.g. from Gemini Veo / Google Flow AI Pro) into one
 * normalized 1080x1920 vertical MP4 with optional voiceover/BGM.
 */
function concatVideoClips({ clipPaths, outputMp4Path, audioPath = '' }) {
  const validClips = (clipPaths || []).filter((p) => fs.existsSync(p));
  if (validClips.length === 0) throw new Error('至少需要 1 个视频片段');

  const hasAudio = audioPath && fs.existsSync(audioPath);
  const args = ['-y'];
  for (const clip of validClips) {
    args.push('-i', clip);
  }
  if (hasAudio) {
    args.push('-i', audioPath);
  } else {
    args.push('-f', 'lavfi', '-i', 'anullsrc=channel_layout=stereo:sample_rate=44100');
  }

  const filterParts = [];
  const concatInputs = [];
  validClips.forEach((_, idx) => {
    filterParts.push(
      `[${idx}:v]scale=1080:1920:force_original_aspect_ratio=decrease,` +
      `pad=1080:1920:(ow-iw)/2:(oh-ih)/2:color=#16181D,setsar=1,fps=30,format=yuv420p[v${idx}]`
    );
    concatInputs.push(`[v${idx}]`);
  });

  filterParts.push(`${concatInputs.join('')}concat=n=${validClips.length}:v=1:a=0[vout]`);
  args.push('-filter_complex', filterParts.join(';'), '-map', '[vout]');
  args.push('-map', `${validClips.length}:a`, '-c:a', 'aac', '-b:a', '128k', '-shortest');

  args.push('-c:v', 'libx264', '-preset', 'fast', '-crf', '22', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', outputMp4Path);

  execFileSync('ffmpeg', args, { timeout: 180000, stdio: 'pipe' });

  return {
    outputMp4Path,
    durationSeconds: probeDurationSeconds(outputMp4Path),
    clipCount: validClips.length,
  };
}

module.exports = {
  checkFfmpeg,
  generateTtsAudio,
  probeDurationSeconds,
  assembleSlideshowVideo,
  concatVideoClips,
};
