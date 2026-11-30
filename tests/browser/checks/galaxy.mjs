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
  {
    name: 'galaxy controls share one visible row without scrolling at all panel sizes',
    path: '/?debug=1',
    uiOnly: true,
    async run({ page, url, outDir }) {
      // Preserve the runner's software UI drawing-buffer cap across page loads.
      const capped = await page.evaluate(() => {
        const canvas = document.querySelector('#universe');
        return canvas.width * canvas.height <= 4096;
      });
      const measurements = [];
      for (const [width, height] of [[1440, 900], [1440, 820], [1280, 740], [1000, 800], [375, 812]]) {
        await page.setViewportSize({ width, height });
        await page.goto(`${url}/?debug=1`, { waitUntil: 'load' });
        await page.waitForFunction(capped => {
          if (!window.eventHorizon?.debug) return false;
          if (capped) window.eventHorizon.debug.setRenderBudget(4096);
          return window.eventHorizon.getState().clock > 0;
        }, capped);
        if (await page.locator('.control-panel').evaluate(panel => panel.inert)) {
          await page.locator('.panel-toggle').click();
        }
        await page.waitForFunction(() => {
          const panel = document.querySelector('.control-panel');
          return !panel.inert && getComputedStyle(panel).opacity === '1';
        });
        await page.locator('.control-panel').evaluate(panel => { panel.scrollTop = 0; });
        await page.waitForFunction(() => document.querySelector('.control-panel').scrollTop === 0);
        const layout = await page.evaluate(() => {
          const panel = document.querySelector('.control-panel');
          const row = panel.querySelector('.alignment-row');
          const align = row.querySelector('[data-action="align"]');
          const galaxy = row.querySelector('[data-action="galaxy"]');
          const rect = element => {
            const { top, bottom, left, right, width, height } = element.getBoundingClientRect();
            return { top, bottom, left, right, width, height };
          };
          const panelRect = rect(panel);
          const top = panelRect.top + panel.clientTop, left = panelRect.left + panel.clientLeft;
          return {
            viewport: { width: innerWidth, height: innerHeight },
            panel: panelRect,
            clientBox: { top, bottom: top + panel.clientHeight, left, right: left + panel.clientWidth,
              width: panel.clientWidth, height: panel.clientHeight },
            scrollTop: panel.scrollTop,
            row: { ...rect(row), scrollWidth: row.scrollWidth, clientWidth: row.clientWidth },
            align: rect(align), galaxy: rect(galaxy),
            state: rect(galaxy.querySelector('.galaxy-state')), key: rect(galaxy.querySelector('kbd')),
          };
        });
        measurements.push(layout);
        await writeFile(join(outDir, 'galaxy-layout.json'), JSON.stringify(measurements, null, 2) + '\n');
        const context = `${width}x${height}: ${JSON.stringify(layout)}`;
        assert.equal(layout.scrollTop, 0, context);
        for (const box of [layout.state, layout.key]) {
          assert.ok(box.top >= layout.clientBox.top && box.bottom <= layout.clientBox.bottom
            && box.left >= layout.clientBox.left && box.right <= layout.clientBox.right, context);
        }
        assert.equal(layout.align.top, layout.galaxy.top, context);
        assert.ok(layout.align.right <= layout.galaxy.left, context);
        assert.ok(layout.align.height <= 31 && layout.galaxy.height <= 31, context);
        assert.ok(layout.row.scrollWidth <= layout.row.clientWidth, context);
        assert.ok(layout.row.height <= 31, context);
      }
    },
  },
];
