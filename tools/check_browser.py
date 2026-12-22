"""Render each season, weather and mode of the split build and save review images.

Run `python3 serve.py` style server on port 8765 first. Pass scene names to limit the run;
several processes can each take a share. WebGPU runs on SwiftShader, so this verifies
correctness, not speed.
"""
import asyncio, json, os, sys
from pathlib import Path
from playwright.async_api import async_playwright

OUT = Path(__file__).resolve().parent.parent / 'review'
WEBGPU = ['--enable-unsafe-webgpu', '--use-webgpu-adapter=swiftshader', '--enable-features=Vulkan', '--use-vulkan=swiftshader', '--use-angle=swiftshader', '--enable-unsafe-swiftshader']
SCENES = {
    'winter': ('season=0&hour=8.3', {'view': '01'}),
    'phoenix': ('season=0&hour=8.3', {'view': '10'}),
    'eaves': ('season=0&hour=8.3', {'view': '16'}),
    'spring': ('season=1.05&hour=10', {'view': '01'}),
    'summer-rain': ('season=2&hour=14&weather=rain', {'view': '01'}),
    'autumn': ('season=3&hour=10.5', {'view': '01'}),
    'night': ('season=3&hour=18.6&light=1', {'view': '01'}),
    'garden': ('season=3&hour=15', {'view': 'garden'}),
    'rear': ('season=1.05&hour=10', {'view': '14'}),
    'exploded': ('season=3&hour=10', {'state': {'explode': 1}}),
    'assembly': ('season=0', {'filmTime': 8.5}),
    'hybrid': ('season=3&hour=10.5&lodonly&density=.2', {'render': 'hybrid', 'view': '12', 'count': 6}),
    'webgl-fallback': ('season=3&hour=10.5&backend=webgl', {'view': '01'}),
    'light': ('season=0&hour=8.3&backend=webgl&render=light', {'view': '01'}),
}

async def main():
    names = sys.argv[1:] or list(SCENES)
    async with async_playwright() as p:
        browser = await p.chromium.launch(headless=True, executable_path=os.environ.get('CHROMIUM'), args=WEBGPU)
        for name in names:
            query, action = SCENES[name]
            page = await browser.new_page(viewport={'width': 960, 'height': 600}); page.set_default_timeout(400000)
            errors = []
            page.on('pageerror', lambda e: errors.append(str(e)))
            page.on('console', lambda m: errors.append(m.text[:600]) if m.type == 'error' else None)
            await page.goto(f'http://127.0.0.1:8765/index.html?clean&frames=1&{query}')
            await page.wait_for_function('!!(window.__inspect || window.__kinkakujiError)')
            state = await page.evaluate('a => window.__inspect(a)', {'count': 4, **action})
            image = OUT / f'{name}.png'; await page.screenshot(path=str(image), timeout=400000)
            # A blank or black frame means a pass failed without raising an error.
            spread = await page.evaluate('''async url => { const i = new Image(); i.src = url; await i.decode(); const c = new OffscreenCanvas(96, 60), x = c.getContext('2d'); x.drawImage(i, 0, 0, 96, 60);
              const d = x.getImageData(0, 0, 96, 60).data, v = []; for (let k = 0; k < d.length; k += 4) v.push(d[k] + d[k + 1] + d[k + 2]); return Math.max(...v) - Math.min(...v); }''', f'http://127.0.0.1:8765/review/{name}.png')
            print(json.dumps({'scene': name, 'backend': state['backend'], 'mode': state['mode'], 'hybrid': state['hybrid'], 'contrast': spread, 'errors': errors}, ensure_ascii=False), flush=True)
            assert not errors, errors
            assert spread > 150, f'{name} is blank'
            assert state['backend'] == ('webgl' if 'webgl' in query else 'webgpu'), state
            assert name != 'hybrid' or state['hybrid'] == 1, state
            await page.close()
        await browser.close()

if __name__ == "__main__": asyncio.run(main())
