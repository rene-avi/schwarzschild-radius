import assert from 'node:assert/strict';
import { join } from 'node:path';
import { writeFile } from 'node:fs/promises';
import { pixels, afterRender, settledExposure } from '../pixels.mjs';

const state = page => page.evaluate(() => window.eventHorizon.getState());
const orbit = camera => ({ radius: camera.radius, theta: camera.theta, elevation: camera.elevation });

async function visibility(page, shown) {
  await page.waitForFunction(shown => window.eventHorizon.getState().galaxy === shown
    && document.querySelector('[data-action="galaxy"]').getAttribute('aria-pressed') === String(shown)
    && document.querySelector('.galaxy-state').textContent === (shown ? 'ON' : 'OFF'), shown);
}

// Computed by tests/galaxy.test.js at 1440x900, not the approximate source position.
const primary = { x: 922.6765357919487, y: 96.91137406857973 };
const box = { x: Math.round(primary.x - 120), y: Math.round(primary.y - 100), width: 240, height: 200 };

function changedPixels(a, b) {
  let count = 0;
  // The centred box extends three pixels above the viewport.
  for (let y = Math.max(0, box.y); y < Math.min(a.height, box.y + box.height); y++) {
    for (let x = Math.max(0, box.x); x < Math.min(a.width, box.x + box.width); x++) {
      const before = a.rgb(x, y), after = b.rgb(x, y);
      if (before.some((value, i) => Math.abs(value - after[i]) >= 12)) count++;
    }
  }
  return count;
}

export const checks = [
  {
    name: 'galaxy starts hidden and button toggles without moving camera while G enables alignment',
    path: '/?debug=1',
    uiOnly: true,
    async run({ page }) {
      await visibility(page, false);
      const button = page.locator('[data-action="galaxy"]');
      const initial = orbit((await state(page)).camera);
      for (const shown of [true, false]) {
        await button.click();
        await visibility(page, shown);
        assert.deepEqual(orbit((await state(page)).camera), initial, 'toggle preserves radius, theta and elevation');
        await page.waitForFunction(shown => document.querySelector('.notice').textContent
          === `EMBERWHEEL · background galaxy ${shown ? 'shown' : 'hidden'}`, shown);
      }
      await page.keyboard.press('KeyG');
      await visibility(page, true);
      await page.waitForFunction(() => window.eventHorizon.getState().camera.radius === 35
        && document.querySelector('.notice').textContent === 'GALACTIC ALIGNMENT · Emberwheel forms an Einstein ring');
      await page.keyboard.press('KeyG');
      await visibility(page, true);
      assert.equal((await state(page)).camera.radius, 35);
      await page.keyboard.press('KeyR');
      await visibility(page, true);
      await page.waitForFunction(() => window.eventHorizon.getState().camera.radius === 23);
      await page.locator('[data-preset="quiet"]').click();
      await page.waitForFunction(() => window.eventHorizon.getState().settings.name === 'Quiet');
      await visibility(page, true);
      const beforeDebug = orbit((await state(page)).camera);
      for (const galaxy of [false, true, false]) {
        await afterRender(page, { layers: { galaxy } });
        await visibility(page, galaxy);
        assert.deepEqual(orbit((await state(page)).camera), beforeDebug, 'debug toggle preserves camera');
      }
      await afterRender(page, { layers: { galaxy: true } });
      await visibility(page, true);
      await page.reload({ waitUntil: 'load' });
      await page.waitForFunction(() => {
        if (!window.eventHorizon?.debug) return false;
        window.eventHorizon.debug.setRenderBudget(4096);
        return true;
      });
      await page.waitForFunction(() => window.eventHorizon?.getState().renderedFrames > 0);
      await visibility(page, false);
    },
  },
  {
    name: 'galaxy pixels appear on enable and return to the identical hidden sky',
    path: '/?debug=1',
    gpu: true,
    viewport: { width: 1440, height: 900 },
    async run({ page, outDir }) {
      await page.locator('[data-quality="high"]').click();
      await page.waitForFunction(() => window.eventHorizon.getState().qualityMode === 'high'
        && window.eventHorizon.getState().renderScale === 1);
      await page.evaluate(() => {
        window.eventHorizon.debug.setPaused(true);
        window.eventHorizon.debug.setSimulationTime(0);
      });
      await afterRender(page, { camera: { radius: 23, theta: 0.05, elevation: 0.23, yaw: 0, pitch: 0 },
        layers: { galaxy: false } });
      await page.keyboard.press('KeyH');
      await page.waitForFunction(() => getComputedStyle(document.querySelector('#hud')).opacity === '0'
        && window.eventHorizon.getState().paused && window.eventHorizon.getState().simulationTime === 0);
      const images = [];
      for (const [name, galaxy] of [['off', false], ['on', true], ['off-again', false]]) {
        await afterRender(page, { layers: { galaxy } });
        await visibility(page, galaxy);
        await settledExposure(page);
        const image = pixels(await page.screenshot({ path: join(outDir, `galaxy-${name}.png`), scale: 'css' }));
        assert.equal(image.width, 1440);
        assert.equal(image.height, 900);
        images.push(image);
      }
      const enabled = changedPixels(images[0], images[1]), restored = changedPixels(images[0], images[2]);
      await writeFile(join(outDir, 'galaxy-pixels.json'), JSON.stringify({ primary, box,
        threshold: 12, enabled, restored }, null, 2));
      assert.ok(enabled >= 2000, `${enabled} changed pixels on enable; expected at least 2000`);
      assert.ok(restored <= 50, `${restored} changed pixels after hiding again; expected at most 50`);
    },
  },
];
