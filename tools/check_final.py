"""Exercise the standalone file offline: controls, film, export, sound and path tracing.

Pass `trace` to run only the path tracing checks.
"""
import asyncio, json, os, sys
from pathlib import Path
from playwright.async_api import async_playwright
from check_browser import WEBGPU, OUT

# Pretends to be a laptop with two GPUs besides the software adapter.
TWO_GPUS = '''(() => {
  const request = navigator.gpu.requestAdapter.bind(navigator.gpu);
  navigator.gpu.requestAdapter = async (options = {}) => {
    const adapter = await request(); if (options.forceFallbackAdapter) return adapter;
    const [vendor, architecture] = options.powerPreference === 'low-power' ? ['intel', 'xe'] : ['nvidia', 'lovelace'], info = { vendor, architecture, device: '', description: '', isFallbackAdapter: false };
    Object.defineProperty(adapter, 'info', { value: info }); const open = adapter.requestDevice.bind(adapter);
    adapter.requestDevice = async descriptor => { const device = await open(descriptor); Object.defineProperty(device, 'adapterInfo', { value: info }); return device; };
    return adapter;
  };
})()'''


async def check_gpus(browser, passed, errors):
    context = await browser.new_context(viewport={'width': 480, 'height': 300}, device_scale_factor=1)
    await context.add_init_script(TWO_GPUS); page = await context.new_page(); page.set_default_timeout(280000)
    page.on('pageerror', lambda e: errors.append(str(e)))
    loaded = lambda: page.wait_for_function('window.__kinkakuji?.ready && !document.getElementById("gpu").disabled')
    name = lambda: page.evaluate('document.getElementById("gpu").textContent')
    async def switch(choice):
        await page.evaluate('document.getElementById("gpu").click()'); await page.wait_for_selector('#gpu-menu button')
        async with page.expect_navigation(wait_until='domcontentloaded'): await page.evaluate(f'document.querySelector("[data-gpu={choice}]").click()')
        await loaded(); return await name()
    await page.goto('http://127.0.0.1:8765/index.html?render=light&lodonly&density=.02&season=2&hour=15&weather=rain&view=16', wait_until='domcontentloaded'); await loaded()
    first, before = await name(), await page.evaluate('window.__kinkakuji.position')
    await page.evaluate('document.getElementById("gpu").click()'); await page.wait_for_selector('#gpu-menu button')
    choices = await page.evaluate('[...document.querySelectorAll("#gpu-menu button")].map(b => b.dataset.gpu)')
    passed('gpu_list', choices == ['high', 'low', 'software', 'webgl'] and 'NVIDIA' in first)
    await page.keyboard.press('Escape'); passed('gpu_menu_closes', await page.evaluate('document.getElementById("gpu-menu").hidden'))
    low = await switch('low'); after = await page.evaluate('window.__kinkakuji.position')
    kept = await page.evaluate('[document.getElementById("season").value, document.getElementById("hour").value, document.querySelector("[data-weather=rain]").getAttribute("aria-pressed")]')
    passed('gpu_switch_keeps_scene', 'INTEL XE' in low and max(abs(a - b) for a, b in zip(before, after)) < .01 and [float(kept[0]), float(kept[1]), kept[2]] == [2, 15, 'true'])
    software = await switch('software'); passed('gpu_switch_software', 'SWIFTSHADER' in software.upper())
    webgl = await switch('webgl'); passed('gpu_switch_webgl', 'WEBGL 2' in webgl and await page.evaluate('window.__kinkakuji.backend') == 'webgl')
    passed('gpu_switch_back', await switch('high') == first)
    print('GPUs', [first, low, software, webgl], flush=True); await context.close()


async def main():
    checks, errors, requests = {}, [], []
    async with async_playwright() as p:
        browser = await p.chromium.launch(headless=True, executable_path=os.environ.get('CHROMIUM'), args=[*WEBGPU, '--autoplay-policy=no-user-gesture-required'])
        if 'trace' not in sys.argv[1:]: await check_gpus(browser, lambda name, value: (checks.__setitem__(name, bool(value)), print(name, bool(value), flush=True)), errors)
        if 'gpu' in sys.argv[1:]: print(errors); await browser.close(); return
        # Software rendering is slow, so keep the frame small.
        context = await browser.new_context(viewport={'width': 1100, 'height': 680}, device_scale_factor=1)
        page = await context.new_page(); page.set_default_timeout(280000)
        page.on('pageerror', lambda e: errors.append(str(e)))
        page.on('console', lambda m: errors.append(m.text[:600]) if m.type == 'error' else None)
        page.on('request', lambda r: requests.append(r.url) if r.url.startswith(('http:', 'https:')) else None)
        url = 'http://127.0.0.1:8765/Kinkakuji.html?render=light&lodonly&density=.15&samples=1'
        await page.goto(url, wait_until='domcontentloaded'); await context.set_offline(True)
        await page.wait_for_function('window.__kinkakuji?.ready && !document.querySelector("#film").disabled')
        def passed(name, value=True): checks[name] = bool(value); print(name, bool(value), flush=True)
        passed('bilingual_labels_and_gpu', await page.evaluate('''[...document.querySelectorAll(".controls-panel button")].every(b => b.querySelector("[lang=ja]")?.textContent && b.querySelector("[lang=en]")?.textContent) && document.getElementById("gpu").textContent.includes(" · ")'''))
        passed('offline_start'); state = lambda: page.evaluate('window.__kinkakuji')
        if 'trace' not in sys.argv[1:]:
            await page.screenshot(path=str(OUT / 'interface.png'), timeout=280000)
            await page.set_viewport_size({'width': 760, 'height': 330})
            await page.mouse.move(440, 50); await page.mouse.down(); await page.mouse.move(520, 62, steps=3); await page.mouse.up()
            await page.wait_for_function('Math.abs(window.__kinkakuji.position[0] - 41.88939) > .1'); passed('orbit')
            await page.click('#reset-view'); await page.wait_for_function('Math.abs(window.__kinkakuji.position[0] - 41.88939) < .01'); passed('reset')
            async with page.expect_download() as event: await page.click('#save-image')
            saved = OUT / 'saved-view.png'; await (await event.value).save_as(str(saved)); passed('png_export', saved.stat().st_size > 20000); saved.unlink()
            await page.keyboard.press('3'); await page.wait_for_function('window.__kinkakuji.preset === "12"'); passed('keyboard_views'); await page.keyboard.press('1')
            await page.evaluate('for (const [id, v] of [["season", 2.4], ["hour", 16]]) { const e = document.getElementById(id); e.value = v; e.dispatchEvent(new Event("input")); }')
            await page.wait_for_function('Math.abs(window.__kinkakuji.world.season - 2.4) < .02 && Math.abs(window.__kinkakuji.world.hour - 16) < .1'); passed('season_and_hour')
            await page.click('[data-weather=rain]'); await page.wait_for_function('window.__kinkakuji.world.rainfall > .2 && window.__kinkakuji.world.wetness > 0'); passed('weather')
            await page.click('#sound'); await page.wait_for_timeout(1500); passed('sound', await page.get_attribute('#sound', 'aria-pressed') == 'true')
            # Rain is still falling here; the viewpoint picks the players.
            await page.wait_for_function('window.__kinkakuji.music === "rain/01"'); await page.keyboard.press('3'); await page.wait_for_function('window.__kinkakuji.music === "rain/12"'); passed('music_follows_scene')
            await page.keyboard.press('1'); await page.click('#sound')
            await page.click('#explode'); await page.wait_for_function('window.__kinkakuji.world.explode > .4'); passed('explode'); await page.click('#explode')
            await page.click('#build'); await page.wait_for_function('window.__kinkakuji.world.build < .5'); passed('assembly')
            await page.click('#film'); await page.wait_for_function('window.__kinkakuji.film > .5'); await page.mouse.click(400, 50)
            await page.wait_for_function('window.__kinkakuji.film === null && window.__kinkakuji.world.build === 1'); passed('film_and_interrupt')
        await page.set_viewport_size({'width': 260, 'height': 180})
        # A resize cancels tracing, and slow frames deliver it late.
        await page.wait_for_function('document.querySelector("canvas").clientWidth === 260')
        trace = 'window.__kinkakuji.trace'; button = page.locator('#raytrace')
        async def press(): await page.evaluate('document.getElementById("raytrace").click()')
        async def turn():
            # The panel covers most of this tiny window, so drive the controls directly.
            await page.evaluate('''() => { const c = document.querySelector('canvas'); const send = (type, x) => c.dispatchEvent(new PointerEvent(type, { pointerId: 1, pointerType: 'mouse', button: 0, buttons: 1, clientX: x, clientY: 40, bubbles: true }));
              c.setPointerCapture = c.releasePointerCapture = () => {}; send('pointerdown', 100); send('pointermove', 130); send('pointerup', 130); }''')
        await press(); await page.wait_for_function(f'{trace}?.phase === "prepare" && {trace}.progress > 0'); passed('trace_progress_shown', await button.is_disabled() and not await page.evaluate('document.getElementById("trace").hidden'))
        await turn(); await page.wait_for_function(f'{trace} === null'); passed('trace_cancel_preparing', await button.is_enabled() and await page.evaluate('document.getElementById("trace").hidden'))
        await press(); await page.wait_for_function(f'{trace}?.shown || window.__kinkakujiTraceError'); passed('path_tracing', not await page.evaluate('window.__kinkakujiTraceError'))
        await turn(); await page.wait_for_function(f'{trace} === null'); passed('trace_cancel_rendering', await button.is_enabled())
        await press(); await page.wait_for_function(f'{trace}?.phase === "done"'); passed('trace_completes', await button.is_disabled()); last = await state()
        external = [r for r in requests if r != url]
        report = {'checks': checks, 'external_requests': external, 'errors': errors, 'backend': last['backend'], 'samples': last['samples'], 'renderer': 'Chromium with SwiftShader; not a benchmark of a physical GPU.'}
        if 'trace' not in sys.argv[1:]: (OUT / 'final_report.json').write_text(json.dumps(report, ensure_ascii=False, indent=2))
        await browser.close()
    assert not external, external
    assert not errors, errors
    assert all(checks.values()), checks

asyncio.run(main())
