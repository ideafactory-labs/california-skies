// Plays the real page in a real browser, at laptop and phone size. Saves screenshots to out/.
// Frame rate is not judged here: CI draws in software, so it says nothing about a phone.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { existsSync, mkdirSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';

const site = new URL('../../site/', import.meta.url);
const types = { html: 'text/html', js: 'text/javascript', css: 'text/css', json: 'application/json' };
let bytes = 0, start = 0;
const server = createServer(async (req, res) => {
  const path = new URL(req.url, 'http://x').pathname.slice(1) || 'index.html';
  try {
    const body = await readFile(new URL(path, site));
    bytes += body.length;
    res.writeHead(200, { 'content-type': types[path.split('.').pop()] || 'application/octet-stream', 'content-length': body.length }).end(body);
  } catch { res.writeHead(404).end(); }
}).listen(0);
await new Promise((r) => server.once('listening', r));
const home = `http://localhost:${server.address().port}/`;
const executablePath = [process.env.CHROME, '/usr/bin/google-chrome', '/opt/pw-browsers/chromium'].find((p) => p && existsSync(p));
const browser = await chromium.launch({ executablePath, args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
mkdirSync('out', { recursive: true });

const sizes = {
  laptop: { viewport: { width: 960, height: 600 } },
  phone: { viewport: { width: 390, height: 780 }, hasTouch: true, isMobile: true },
  'phone-sideways': { viewport: { width: 780, height: 390 }, hasTouch: true, isMobile: true },
};

async function play(name, options) {
  const context = await browser.newContext(options), page = await context.newPage(), problems = [];
  page.on('console', (m) => (m.type() === 'error' || /^scenery:/.test(m.text())) && problems.push(m.text()));
  page.on('pageerror', (e) => problems.push(e.message));
  page.on('request', (r) => { if (!r.url().startsWith(home) && !/^(data|blob):/.test(r.url())) problems.push(`outside request: ${r.url()}`); });
  const state = () => page.evaluate(() => game.state);
  const shot = (what) => page.screenshot({ path: `out/${name}-${what}.png` });

  await page.goto(home);
  await page.waitForSelector('body[data-mode=title]', { timeout: 60000 });
  if (!start) start = bytes;
  await shot('title');

  // One tap and it's flying, toward the bridge.
  await page.click('#fly');
  const began = await state();
  assert.equal(began.mode, 'flying');
  assert.ok(began.y > 300 && began.heading > 1.2 && began.heading < 2, 'starts high, heading east');

  // Steering with the real controls turns the plane.
  if (options.hasTouch) {
    const cdp = await context.newCDPSession(page), b = await page.locator('#stick').boundingBox();
    const x = b.x + 100, y = b.y + b.height - 110, touch = (type, px) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x: px, y }] });
    await touch('touchStart', x); await touch('touchMove', x + 55);
    await page.waitForFunction(() => game.state.bank > 0.3, null, { timeout: 20000 });
    await touch('touchEnd');
    // Nothing overlaps, and everything is on screen and big enough for a thumb.
    const boxes = await page.evaluate(() => ['dials', 'pause', 'boost', 'throttle'].map((id) => { const r = document.getElementById(id).getBoundingClientRect(); return [id, r.left, r.top, r.right, r.bottom]; }));
    for (const [id, l, t, r, btm] of boxes) {
      assert.ok(l >= 0 && t >= 0 && r <= options.viewport.width && btm <= options.viewport.height, `${id} is off screen`);
      assert.ok(r - l >= 44 && btm - t >= 40, `${id} is too small`);
      for (const [o, l2, t2, r2, b2] of boxes) assert.ok(o === id || r <= l2 || r2 <= l || btm <= t2 || b2 <= t, `${id} overlaps ${o}`);
    }
  } else {
    await page.keyboard.down('ArrowRight');
    await page.waitForFunction(() => game.state.bank > 0.3, null, { timeout: 20000 });
    await page.keyboard.up('ArrowRight');
  }

  // Pausing holds the plane still; resuming lets it go on.
  await page.click('#pause');
  const held = await state(); await page.waitForTimeout(400);
  assert.equal((await state()).x, held.x);
  await shot('paused');
  await page.click('#resume');

  // Fly into a hillside: a puff, and back in the air within two seconds of game time.
  await page.evaluate(() => game.put(-122.5965, 37.9238, 1250, 0, -0.9));
  await page.evaluate(() => { dispatchEvent(new KeyboardEvent('keydown', { code: 'ArrowDown' })); });
  await page.waitForFunction(() => game.state.crashed, null, { timeout: 30000 });
  const hit = (await state()).time;
  await page.evaluate(() => { dispatchEvent(new KeyboardEvent('keyup', { code: 'ArrowDown' })); });
  await page.waitForFunction(() => !game.state.crashed, null, { timeout: 30000 });
  assert.ok((await state()).time - hit < 2, 'respawn is quick');

  // What a frame costs, and how it looks, in the busiest places.
  await page.evaluate(() => game.freeze());
  const most = options.hasTouch ? 600000 : 1000000;
  for (const [what, ...at] of [['bridge', -122.515, 37.826, 330, 1.75], ['city', -122.425, 37.806, 420, 2.23], ['tamalpais', -122.585, 37.885, 420, 0.35], ['coast', -122.68, 37.93, 500, 2.4]]) {
    // Wait, without the cost of drawing, until the photos and buildings around have arrived.
    const cost = await page.evaluate(async (a) => {
      for (let calm = 0, until = performance.now() + 60000; calm < 4 && performance.now() < until;) {
        game.put(...a);
        await new Promise((r) => setTimeout(r, 15));
        calm = game.settled ? calm + 1 : 0;
      }
      game.put(...a); game.draw(0.001);
      return { ...game.cost, settled: game.settled };
    }, at);
    await shot(what);
    console.log(`${name} ${what}: ${cost.calls} draw calls, ${cost.triangles} triangles`);
    assert.ok(cost.settled, `${what}: scenery did not finish loading`);
    assert.ok(cost.calls < 300 && cost.triangles < most, `${what} is over budget`);
    if (what === 'city') assert.ok(cost.triangles > 200000, 'the city has buildings');
  }
  assert.deepEqual(problems, []);
  await context.close();
}

try {
  await play('laptop', sizes.laptop);
  assert.ok(start < 14e6, `${start} bytes to start`);
  console.log(`download before flying: ${(start / 1e6).toFixed(1)} MB`);
  await Promise.all([play('phone', sizes.phone), play('phone-sideways', sizes['phone-sideways'])]);
  console.log('browser ok');
} finally { await browser.close(); server.close(); }
