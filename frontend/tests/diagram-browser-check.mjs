import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { setTimeout as wait } from 'node:timers/promises';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import net from 'node:net';
import { fileURLToPath } from 'node:url';
import { createDiagramChromeProfile, findDiagramChrome } from './diagram-test-chrome.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const port = await new Promise((resolve, reject) => { const probe = net.createServer(); probe.once('error', reject); probe.listen(0, '127.0.0.1', () => { const assigned = probe.address().port; probe.close(() => resolve(assigned)); }); });
const url = `http://127.0.0.1:${port}/FlavorInsightAI/tests/diagram-engine-check.html`;
const server = spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', String(port), '--strictPort'], { cwd: root, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
let serverLog = '';
server.stdout.on('data', chunk => { serverLog = (serverLog + chunk).slice(-3000); });
server.stderr.on('data', chunk => { serverLog = (serverLog + chunk).slice(-3000); });
let chrome;
let socket;
let profileResource;
try {
  let live = false;
  for (let attempt = 0; attempt < 40; attempt++) {
    try { const response = await fetch(url); if (response.ok) { live = true; break; } } catch { /* startup */ }
    await wait(250);
  }
  assert.ok(live, 'Vite test page did not start');
  const moduleResponse = await fetch(`http://127.0.0.1:${port}/FlavorInsightAI/tests/diagram-engine-check.jsx`);
  assert.equal(moduleResponse.status, 200, (await moduleResponse.text()).slice(0, 800));
  const executable = findDiagramChrome();
  profileResource = await createDiagramChromeProfile();
  const debugPort = await new Promise((resolve, reject) => { const probe = net.createServer(); probe.once('error', reject); probe.listen(0, '127.0.0.1', () => { const assigned = probe.address().port; probe.close(() => resolve(assigned)); }); });
  chrome = spawn(executable, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', `--user-data-dir=${profileResource.profile}`, '--remote-debugging-address=127.0.0.1', `--remote-debugging-port=${debugPort}`, 'about:blank'], { windowsHide: true, stdio: 'ignore' });
  let target;
  for (let attempt = 0; attempt < 40; attempt++) {
    try { const response = await fetch(`http://127.0.0.1:${debugPort}/json/new?${encodeURIComponent(url)}`, { method: 'PUT' }); if (response.ok) { target = await response.json(); break; } } catch { /* browser startup */ }
    await wait(250);
  }
  assert.ok(target?.webSocketDebuggerUrl, 'Chrome DevTools target not available');
  socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.addEventListener('open', resolve, { once: true }); socket.addEventListener('error', reject, { once: true }); });
  let id = 0;
  const pending = new Map();
  const events = [];
  socket.addEventListener('message', event => { const packet = JSON.parse(event.data); if (!packet.id) { if (['Runtime.exceptionThrown','Log.entryAdded','Network.loadingFailed'].includes(packet.method)) events.push(packet); return; } const entry = pending.get(packet.id); if (entry) { pending.delete(packet.id); entry(packet); } });
  const call = (method, params = {}) => new Promise((resolve, reject) => { const requestId = ++id; pending.set(requestId, packet => packet.error ? reject(new Error(packet.error.message)) : resolve(packet.result)); socket.send(JSON.stringify({ id: requestId, method, params })); });
  await call('Runtime.enable'); await call('Log.enable'); await call('Network.enable'); await call('Page.enable'); await call('Page.reload', { ignoreCache: true });
  const evaluate = expression => new Promise((resolve, reject) => { const requestId = ++id; pending.set(requestId, packet => packet.error ? reject(new Error(packet.error.message)) : packet.result?.exceptionDetails ? reject(new Error(packet.result.exceptionDetails.text)) : resolve(packet.result?.result?.value)); socket.send(JSON.stringify({ id: requestId, method: 'Runtime.evaluate', params: { expression, returnByValue: true, awaitPromise: true } })); });
  let observed;
  for (let attempt = 0; attempt < 60; attempt++) {
    observed = await evaluate('({text:document.body.innerText,svgs:document.querySelectorAll(".mermaid-diagram__graphic svg").length,html:document.body.innerHTML.slice(0,300)})');
    if (observed?.svgs === 2 && observed.text.includes('真菌分析')) break;
    await wait(250);
  }
  assert.equal(observed?.svgs, 2, JSON.stringify({ observed, events, serverLog, serverExit: server.exitCode }));
  assert.match(observed.text, /真菌分析/u);
  assert.match(observed.text, /理化检测/u);
  assert.match(observed.text, /SYNTAX|RENDER/u);
  assert.match(observed.text, /No diagram source provided\./u);
  assert.equal(await evaluate('document.querySelector(".mermaid-diagram--dark svg")?.getAttribute("data-mermaid-version")'), '13.0.0');
  const evidenceDir = path.join(root, '..', '_local', 'mermaid-engine');
  await mkdir(evidenceDir, { recursive: true });
  await call('Emulation.setDeviceMetricsOverride', { width: 1366, height: 900, deviceScaleFactor: 1, mobile: false });
  const desktopShot = await call('Page.captureScreenshot', { format: 'png' });
  await writeFile(path.join(evidenceDir, 'desktop.png'), Buffer.from(desktopShot.data, 'base64'));
  const typeChecks = await evaluate(`(async () => {
    const [{ createDiagramRenderer }, { generateMermaid }] = await Promise.all([import('/FlavorInsightAI/src/diagram/renderEngine.js'), import('/FlavorInsightAI/src/diagram/generators.js')]);
    const renderer = await createDiagramRenderer('light');
    const types = ['flowchart','sequence','state','gantt','mindmap','class','er','timeline'];
    const results = [];
    for (const type of types) {
      const spec = { schemaVersion:1, revision:0, diagramType:type, title:'中文 技术路线', direction:['flowchart','state'].includes(type)?'LR':'TB', theme:'light', styles:{}, metadata:{fixture:true}, groups:[], nodes:[{id:'A',label:'酒醅样品',...(type==='gantt'?{start:'2026-01-01',duration:'2d'}:{}),...(type==='timeline'?{period:'第一阶段'}:{})},{id:'B',label:'风味检测',...(type==='gantt'?{start:'2026-01-03',duration:'2d'}:{}),...(type==='timeline'?{period:'第二阶段'}:{}),...(type==='mindmap'?{parentId:'A'}:{})}], edges:['mindmap','gantt','timeline'].includes(type)?[]:[{id:'e',from:'A',to:'B',label:'下一步'}] };
      try { const result = await renderer.render('browser_'+type, generateMermaid(spec)); results.push([type,result.svg.includes('<svg'),result.width>0]); }
      catch (error) { results.push([type,error.code,error.message]); }
    }
    return results;
  })()`);
  assert.deepEqual(typeChecks, ['flowchart','sequence','state','gantt','mindmap','class','er','timeline'].map(type => [type, true, true]));
  await evaluate(`(() => { window.__diagramDownloads=[]; const original=URL.createObjectURL.bind(URL); URL.createObjectURL=blob=>{window.__diagramDownloads.push({type:blob.type,size:blob.size});return original(blob)}; HTMLAnchorElement.prototype.click=function(){window.__diagramDownloads.push({filename:this.download})}; const first=document.querySelector('.mermaid-diagram'); [...first.querySelectorAll('button')].find(button=>button.textContent==='SVG').click(); [...first.querySelectorAll('button')].find(button=>button.textContent==='PNG').click(); })()`);
  let downloads;
  for (let attempt = 0; attempt < 30; attempt++) { downloads = await evaluate('window.__diagramDownloads'); if (downloads?.some(item => item.filename === 'diagram.png')) break; await wait(250); }
  assert.ok(downloads?.some(item => item.type.startsWith('image/svg+xml') && item.size > 100));
  assert.ok(downloads?.some(item => item.type === 'image/png' && item.size > 100));
  assert.ok(downloads?.some(item => item.filename === 'diagram.svg'));
  assert.ok(downloads?.some(item => item.filename === 'diagram.png'));
  const rejectedUnsafeSvg = await evaluate(`(async () => { const {sanitizeSvg}=await import('/FlavorInsightAI/src/diagram/renderEngine.js'); try { sanitizeSvg('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'); return false; } catch (error) { return error.code==='SVG'; } })()`);
  assert.equal(rejectedUnsafeSvg, true);
  const exportChecks = await evaluate(`(async () => {
    const { exportDiagramSvg, exportDiagramPng } = await import('/FlavorInsightAI/src/diagram/exportDiagram.js');
    const parse = source => new DOMParser().parseFromString(source, 'image/svg+xml').documentElement;
    const cases = [
      '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
      '<svg xmlns="http://www.w3.org/2000/svg"><image href="https://example.com/x.png" /></svg>'
    ];
    const results = [];
    for (const source of cases) {
      for (const exporter of [exportDiagramSvg, exportDiagramPng]) {
        try { await exporter(parse(source)); results.push(false); }
        catch { results.push(true); }
      }
    }
    const { sanitizeSvg } = await import('/FlavorInsightAI/src/diagram/renderEngine.js');
    const clean = sanitizeSvg('<svg xmlns="http://www.w3.org/2000/svg"><text onclick="alert(1)">x</text></svg>');
    return { results, strippedEvent: !clean.includes('onclick') };
  })()`);
  assert.deepEqual(exportChecks, { results: [true, true, true, true], strippedEvent: true });
  await call('Emulation.setDeviceMetricsOverride', { width: 375, height: 812, deviceScaleFactor: 1, mobile: true });
  await evaluate(`(() => { const first=document.querySelector('.mermaid-diagram'); [...first.querySelectorAll('button')].find(button=>button.getAttribute('aria-label')==='Zoom in').click(); })()`);
  await wait(100);
  const mobile = await evaluate(`(() => { const first=document.querySelector('.mermaid-diagram'); return {pageWidth:document.documentElement.scrollWidth,viewportWidth:innerWidth,zoom:first.querySelector('output').textContent,canvasScroll:first.querySelector('.mermaid-diagram__viewport').scrollWidth}; })()`);
  assert.ok(mobile.pageWidth <= mobile.viewportWidth + 1, JSON.stringify(mobile));
  assert.equal(mobile.zoom, '125%');
  await evaluate(`[...document.querySelector('.mermaid-diagram').querySelectorAll('button')].find(button=>button.textContent==='Fit').click()`);
  await wait(100);
  const fitted = await evaluate(`(() => { const first=document.querySelector('.mermaid-diagram'); const canvas=first.querySelector('.mermaid-diagram__viewport'); return {zoom:first.querySelector('output').textContent,scrollWidth:canvas.scrollWidth,clientWidth:canvas.clientWidth}; })()`);
  assert.ok(Number.parseInt(fitted.zoom) < 100, JSON.stringify(fitted));
  assert.ok(fitted.scrollWidth <= fitted.clientWidth + 1, JSON.stringify(fitted));
  const mobileShot = await call('Page.captureScreenshot', { format: 'png' });
  await writeFile(path.join(evidenceDir, 'mobile.png'), Buffer.from(mobileShot.data, 'base64'));
  await call('Emulation.clearDeviceMetricsOverride');
  await evaluate(`[...document.querySelectorAll('main > button')].find(button=>button.textContent==='Toggle dark instance').click()`);
  await wait(100);
  assert.equal(await evaluate('document.querySelectorAll(".mermaid-diagram__graphic svg").length'), 1);
  await evaluate(`[...document.querySelectorAll('main > button')].find(button=>button.textContent==='Toggle dark instance').click()`);
  for (let attempt = 0; attempt < 30; attempt++) { if (await evaluate('document.querySelectorAll(".mermaid-diagram__graphic svg").length') === 2) break; await wait(100); }
  assert.equal(await evaluate('document.querySelectorAll(".mermaid-diagram__graphic svg").length'), 2);
  console.log('Browser PASS: React StrictMode, two SVGs, Chinese dynamic update, dark theme, malformed DSL diagnostic');
  console.log('Browser PASS: eight sanitized SVG types, rejected unsafe SVG, mobile zoom and SVG/PNG downloads');
} finally {
  if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ id: 999999, method: 'Browser.close' }));
  socket?.close(); chrome?.kill(); server.kill();
  if (profileResource) { await wait(200); await profileResource.dispose().catch(() => {}); }
}
