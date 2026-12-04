import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { MsEdgeTTS, OUTPUT_FORMAT } from 'msedge-tts';

const outDir = path.resolve(process.argv[2] || 'projects/rating-contrast-01/assets');
fs.mkdirSync(outDir, { recursive: true });

// Naturally flowing spoken Chinese without awkward punctuation or raw % symbols
const SCENES = [
  {
    id: 's1',
    text: '影评人骂成三十分的大烂片，观众却打出八十分高分，到底信谁？',
  },
  {
    id: 's2',
    text: '其实烂番茄这两个分压根不是一回事。专业分看导演怎么炫技，观众分只管这俩小时爽不爽。',
  },
  {
    id: 's3',
    text: '就像毒液，影评人只给百分之三十，但观众看得超爽给了百分之八十。我现在看片前都会把豆瓣、IMDb、烂番茄一起扫一眼，分差一看就懂。',
  },
  {
    id: 's4',
    // Use 芭 in TTS so zh-CN-YunxiNeural strictly pronounces 吧 as 1st tone (bā) instead of neutral tone (ba)
    text: '这对比是在标记芭小程序查的，俩分打架你听谁的？',
  },
];

const FFMPEG_BIN = fs.existsSync('C:\\Users\\zhang\\AppData\\Local\\Microsoft\\WinGet\\Packages\\Gyan.FFmpeg_Microsoft.Winget.Source_8wekyb3d8bbwe\\ffmpeg-8.1.1-full_build\\bin\\ffmpeg.exe')
  ? 'C:\\Users\\zhang\\AppData\\Local\\Microsoft\\WinGet\\Packages\\Gyan.FFmpeg_Microsoft.Winget.Source_8wekyb3d8bbwe\\ffmpeg-8.1.1-full_build\\bin\\ffmpeg.exe'
  : 'ffmpeg';
const FFPROBE_BIN = FFMPEG_BIN.endsWith('ffmpeg.exe') ? FFMPEG_BIN.replace(/ffmpeg\.exe$/, 'ffprobe.exe') : 'ffprobe';

function probeDuration(filePath) {
  const out = execFileSync(FFPROBE_BIN, [
    '-v', 'error',
    '-show_entries', 'format=duration',
    '-of', 'default=noprint_wrappers=1:nokey=1',
    filePath,
  ], { encoding: 'utf8' });
  return Number(parseFloat(out.trim()).toFixed(2));
}

function trimSilenceSafe(rawPath, outPath) {
  // Trim dead leading silence, keep 0.08s tail so final syllable is NEVER clipped
  execFileSync(FFMPEG_BIN, [
    '-y', '-i', rawPath,
    '-af', 'silenceremove=start_periods=1:start_silence=0.02:start_threshold=-40dB,areverse,silenceremove=start_periods=1:start_silence=0.08:start_threshold=-42dB,areverse,apad=pad_dur=0.06',
    '-c:a', 'libmp3lame', '-b:a', '128k',
    outPath,
  ], { stdio: 'pipe' });
}

function generateWarmLofiBgm(outPath, durationSec) {
  // Synthesize a warm, mellow chord pad + gentle rhythmic pulse (low-pass filtered, cozy -20dB feel)
  const dur = Math.ceil(durationSec + 1);
  // Warm 4-bar chord cycle every 8s (Cmaj7 -> Am7 -> Fmaj7 -> G6)
  const expr = [
    '0.18*(',
    '  (lt(mod(t,8),2) * (sin(2*PI*261.63*t)+0.7*sin(2*PI*329.63*t)+0.6*sin(2*PI*392.00*t)+0.5*sin(2*PI*493.88*t))) +',
    '  (between(mod(t,8),2,4) * (sin(2*PI*220.00*t)+0.7*sin(2*PI*261.63*t)+0.6*sin(2*PI*329.63*t)+0.5*sin(2*PI*392.00*t))) +',
    '  (between(mod(t,8),4,6) * (sin(2*PI*174.61*t)+0.7*sin(2*PI*220.00*t)+0.6*sin(2*PI*261.63*t)+0.5*sin(2*PI*329.63*t))) +',
    '  (gte(mod(t,8),6) * (sin(2*PI*196.00*t)+0.7*sin(2*PI*246.94*t)+0.6*sin(2*PI*293.66*t)+0.5*sin(2*PI*329.63*t)))',
    ') * (0.75 + 0.25*sin(2*PI*1.0*t))',
    '+ 0.08*sin(2*PI*65.41*t)*exp(-4*mod(t,0.5))',
  ].join(' ');

  execFileSync(FFMPEG_BIN, [
    '-y', '-f', 'lavfi',
    '-i', `aevalsrc='${expr}':s=44100:d=${dur}`,
    '-af', `lowpass=f=950,highpass=f=55,afade=t=in:st=0:d=0.6,afade=t=out:st=${Math.max(1, durationSec - 0.8)}:d=0.8,volume=0.35`,
    '-c:a', 'pcm_s16le',
    outPath,
  ], { stdio: 'pipe' });
}

async function synthesizeOne(text, rawPath) {
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const tts = new MsEdgeTTS();
      await tts.setMetadata('zh-CN-YunxiNeural', OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3);
      const { audioStream } = tts.toStream(text, { rate: '+14%', pitch: '+0Hz' });
      await new Promise((resolve, reject) => {
        const ws = fs.createWriteStream(rawPath);
        audioStream.pipe(ws);
        ws.on('finish', resolve);
        ws.on('error', reject);
        audioStream.on('error', reject);
      });
      tts.close();
      return;
    } catch (err) {
      if (attempt === 3) throw err;
      await new Promise((r) => setTimeout(r, 800));
    }
  }
}

async function main() {
  const manifest = [];
  let cursor = 0.12;

  const onlyIdx = process.argv.indexOf('--only');
  const onlyId = onlyIdx >= 0 ? process.argv[onlyIdx + 1] : '';

  for (const scene of SCENES) {
    const rawPath = path.join(outDir, `${scene.id}.raw.mp3`);
    const filePath = path.join(outDir, `${scene.id}.mp3`);
    if (!onlyId || onlyId === scene.id || !fs.existsSync(filePath)) {
      await synthesizeOne(scene.text, rawPath);
      trimSilenceSafe(rawPath, filePath);
      try { fs.unlinkSync(rawPath); } catch {}
    }

    const duration = probeDuration(filePath);
    manifest.push({
      id: scene.id,
      file: `./assets/${scene.id}.mp3`,
      text: scene.text,
      start: Number(cursor.toFixed(2)),
      duration,
    });
    cursor += duration + 0.14;
  }

  const popPath = path.join(outDir, 'sfx-pop.wav');
  execFileSync(FFMPEG_BIN, [
    '-y', '-f', 'lavfi',
    '-i', 'sine=frequency=760:duration=0.07',
    '-af', 'afade=t=in:st=0:d=0.01,afade=t=out:st=0.015:d=0.055,volume=0.22',
    popPath,
  ], { stdio: 'pipe' });

  const totalDuration = Number((cursor + 0.4).toFixed(2));
  const bgmPath = path.join(outDir, 'bgm.wav');
  generateWarmLofiBgm(bgmPath, totalDuration);

  const result = { totalDuration, scenes: manifest };
  fs.writeFileSync(path.join(outDir, 'timing.json'), JSON.stringify(result, null, 2), 'utf8');
  console.log(JSON.stringify(result, null, 2));
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
