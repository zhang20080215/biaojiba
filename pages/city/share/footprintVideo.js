const { CITY_COORDS } = require('../../../utils/chinaGeo.js');

const WIDTH = 576;
const HEIGHT = 1024;
const FPS = 20;
const SECONDS = 12;
const TERRAIN_PATH = '/images/city-video-terrain.jpg';
// Natural Earth I shaded relief (public domain), cropped to this geographic extent and color-graded.
// https://www.naturalearthdata.com/downloads/50m-raster-data/50m-natural-earth-1/
const TERRAIN = { west: 42, east: 166, north: 74, south: -14 };
const LONGITUDE_SCALE = Math.cos(34 * Math.PI / 180);
const REVEAL_START = 1.65;
const REVEAL_END = 8.75;
const SUMMARY_START = 9.8;
const OPENING = { lng: 98, lat: 39, zoom: 7, y: 507 };
const OVERVIEW = { lng: 104, lat: 35, zoom: 10.6, y: 478 };
const ACCENTS = { pinkBlue: '#8BE7ED', goldSand: '#FFD78D', greenMist: '#C6EB9A' };

const clamp = x => Math.max(0, Math.min(1, x));
const smooth = x => {
    const p = clamp(x);
    return p * p * (3 - 2 * p);
};
const lerp = (a, b, value) => a + (b - a) * value;

function buildFootprint(cities, markStatusMap, markRecordIdMap, marks) {
    const dates = new Map(marks.map(mark => [mark._id, mark.marked_at]));
    return cities.flatMap((city, index) => {
        if (markStatusMap[city._id] !== 'watched') return [];
        const name = city.shortName || city.name;
        const date = dates.get(markRecordIdMap[city._id]);
        const timestamp = date == null ? NaN : new Date(date).getTime();
        return [{
            name,
            province: city.province || '',
            rank: index,
            time: Number.isFinite(timestamp) ? timestamp : Infinity,
            point: CITY_COORDS[name] || CITY_COORDS[city.name] || null
        }];
    }).sort((a, b) => (a.time - b.time) || (a.rank - b.rank));
}

function selectShots(stops, revealTimes) {
    const places = stops.flatMap((stop, index) => stop.point ? [{ stop, at: revealTimes[index] }] : []);
    const count = Math.min(4, places.length);
    return Array.from({ length: count }, (_, index) => {
        const { stop, at } = places[Math.round(index * (places.length - 1) / Math.max(1, count - 1))];
        const [lng, lat] = stop.point;
        return {
            stop,
            at,
            camera: { lng, lat, zoom: index % 2 === 0 ? 25 : 22, y: 477 }
        };
    });
}

function mapCamera(shots, seconds) {
    let previous = { camera: OPENING, at: 0, stop: null };
    for (const shot of shots) {
        if (seconds < shot.at) {
            const start = Math.max(previous.at, shot.at - (previous.stop ? 1.25 : REVEAL_START));
            const phase = smooth((seconds - start) / (shot.at - start));
            const distance = Math.hypot(shot.camera.lng - previous.camera.lng, shot.camera.lat - previous.camera.lat);
            const pullback = previous.stop ? Math.min(8, distance * 0.31) * Math.sin(Math.PI * phase) : 0;
            return { camera: blendCamera(previous.camera, shot.camera, phase, pullback), focus: previous.stop };
        }
        previous = shot;
    }
    const start = Math.max(previous.at + 0.1, shots.length === 1 ? 6.85 : REVEAL_END + 0.1);
    const phase = smooth((seconds - start) / (SUMMARY_START + 0.55 - start));
    return { camera: blendCamera(previous.camera, OVERVIEW, phase, 0), focus: previous.stop };
}

function blendCamera(from, to, phase, pullback) {
    return {
        lng: lerp(from.lng, to.lng, phase),
        lat: lerp(from.lat, to.lat, phase),
        zoom: lerp(from.zoom, to.zoom, phase) - pullback,
        y: lerp(from.y, to.y, phase)
    };
}

function project(camera, lng, lat) {
    return [WIDTH / 2 + (lng - camera.lng) * camera.zoom * LONGITUDE_SCALE, camera.y + (camera.lat - lat) * camera.zoom];
}

function drawTerrain(ctx, image, camera) {
    ctx.fillStyle = '#0A1C27';
    ctx.fillRect(0, 0, WIDTH, HEIGHT);
    const [left, top] = project(camera, TERRAIN.west, TERRAIN.north);
    const [right, bottom] = project(camera, TERRAIN.east, TERRAIN.south);
    if (image) ctx.drawImage(image, left, top, right - left, bottom - top);

    const step = camera.zoom < 14 ? 10 : 5;
    ctx.strokeStyle = 'rgba(189,226,226,0.1)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let lng = 40; lng <= 170; lng += step) {
        const [x] = project(camera, lng, 0);
        ctx.moveTo(x, 0);
        ctx.lineTo(x, HEIGHT);
    }
    for (let lat = -15; lat <= 75; lat += step) {
        const [, y] = project(camera, 0, lat);
        ctx.moveTo(0, y);
        ctx.lineTo(WIDTH, y);
    }
    ctx.stroke();

    const shade = ctx.createLinearGradient(0, 0, 0, HEIGHT);
    shade.addColorStop(0, '#07151F');
    shade.addColorStop(0.19, 'rgba(7,21,31,0.40)');
    shade.addColorStop(0.42, 'rgba(7,21,31,0.02)');
    shade.addColorStop(0.61, 'rgba(7,21,31,0.10)');
    shade.addColorStop(0.86, 'rgba(7,21,31,0.90)');
    shade.addColorStop(1, '#07151F');
    ctx.fillStyle = shade;
    ctx.fillRect(0, 0, WIDTH, HEIGHT);
}

function dot(ctx, x, y, radius, fill) {
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, Math.PI * 2);
    ctx.fillStyle = fill;
    ctx.fill();
}

function drawPins(ctx, stops, camera, focus, accent, pulseTime, summary) {
    ctx.save();
    for (const stop of stops) {
        if (!stop.point) continue;
        const [x, y] = project(camera, ...stop.point);
        if (x < -20 || x > WIDTH + 20 || y < 70 || y > 815) continue;
        const active = !summary && stop === focus;
        if (active && pulseTime < 0.85) {
            const p = clamp(pulseTime / 0.85);
            ctx.globalAlpha = 1 - p;
            ctx.strokeStyle = accent;
            ctx.lineWidth = 2;
            ctx.beginPath();
            ctx.arc(x, y, 10 + 49 * p, 0, Math.PI * 2);
            ctx.stroke();
        }
        ctx.globalAlpha = active || summary ? 1 : 0.75;
        ctx.shadowColor = accent;
        ctx.shadowBlur = active ? 17 : 0;
        dot(ctx, x, y, active ? 7.5 : 4, accent);
        ctx.shadowBlur = 0;
        if (active) {
            ctx.strokeStyle = accent;
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.arc(x, y, 19, 0, Math.PI * 2);
            ctx.stroke();
            dot(ctx, x, y, 2.6, '#FFFFFF');
        }
    }
    ctx.restore();
}

function drawType(ctx, stops, focus, accent, shown, provinces, seconds) {
    const summary = seconds >= SUMMARY_START;
    const p = summary ? smooth((seconds - SUMMARY_START) / 0.55) : 1;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = accent;
    ctx.fillRect(38, 55, 7, 7);
    ctx.fillStyle = '#DCE9E9';
    ctx.font = '600 21px sans-serif';
    ctx.fillText('标记吧', 55, 64);
    ctx.textAlign = 'right';
    ctx.fillStyle = accent;
    ctx.font = '600 21px monospace';
    ctx.fillText(`${String(shown).padStart(2, '0')} / ${String(stops.length).padStart(2, '0')}`, 538, 63);

    ctx.textAlign = 'left';
    ctx.save();
    ctx.globalAlpha = p;
    const titleY = 805 + (1 - p) * 18;
    if (summary) {
        ctx.fillStyle = '#F3FAF8';
        ctx.font = 'bold 44px sans-serif';
        ctx.fillText('我的城市足迹', 35, titleY - 10);
        ctx.fillStyle = accent;
        ctx.font = '600 55px sans-serif';
        ctx.fillText(String(stops.length), 36, titleY + 68);
        ctx.fillText(String(provinces), 279, titleY + 68);
        ctx.fillStyle = '#A9BEC1';
        ctx.font = '22px sans-serif';
        ctx.fillText('去过的城市', 38, titleY + 105);
        ctx.fillText('点亮的省级地区', 281, titleY + 105);
    } else {
        const inShot = Boolean(focus);
        ctx.fillStyle = accent;
        ctx.font = '600 20px sans-serif';
        ctx.fillText(inShot && focus.province && focus.province !== focus.name ? focus.province : '城市打卡', 38, titleY - 66);
        ctx.fillStyle = '#F3FAF8';
        ctx.font = inShot ? 'bold 84px sans-serif' : 'bold 61px sans-serif';
        ctx.fillText(inShot ? focus.name : '我的城市足迹', 34, titleY + 23, 502);
        if (!inShot) {
            ctx.fillStyle = '#A9BEC1';
            ctx.font = '22px sans-serif';
            ctx.fillText(`回顾 ${stops.length} 座去过的城市`, 38, titleY + 74);
        }
    }
    ctx.restore();

    ctx.fillStyle = 'rgba(205,235,235,0.20)';
    ctx.fillRect(38, 948, 500, 1);
    ctx.fillStyle = accent;
    ctx.fillRect(38, 948, 500 * clamp(seconds / SECONDS), 2);
    ctx.textAlign = 'right';
    ctx.fillStyle = '#768E94';
    ctx.font = '15px sans-serif';
    ctx.fillText('地形 · Natural Earth', 538, 977);
}

function createFootprintRenderer(stops, theme, terrain) {
    const accent = ACCENTS[theme.key] || ACCENTS.pinkBlue;
    const provinces = new Set(stops.map(stop => stop.province).filter(Boolean)).size;
    const revealTimes = stops.map((stop, index) =>
        lerp(REVEAL_START, REVEAL_END, index / Math.max(1, stops.length - 1)));
    const shots = selectShots(stops, revealTimes);

    return (ctx, seconds) => {
        const { camera, focus } = mapCamera(shots, seconds);
        const summary = seconds >= SUMMARY_START;
        const visible = summary ? stops : stops.filter((stop, index) => seconds >= revealTimes[index] - 0.0001);
        const pulseTime = focus ? Math.max(0, seconds - shots.find(shot => shot.stop === focus).at) : 0;
        drawTerrain(ctx, terrain, camera);
        drawPins(ctx, visible, camera, focus, accent, pulseTime, summary);
        drawType(ctx, stops, focus, accent, visible.length, provinces, seconds);
    };
}

module.exports = { WIDTH, HEIGHT, FPS, SECONDS, TERRAIN_PATH, buildFootprint, createFootprintRenderer };
