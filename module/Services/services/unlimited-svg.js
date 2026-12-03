// unlimited-svg -- an image becomes an editable SVG on this node.
// Baidu/Unlimited-SVG (DeepSeek-OCR backbone, 0.5B active) through a PATCHED llama.cpp: the GGUF
// carries an `unlimitedsvg` projector that upstream llama.cpp refuses, so the patch is compiled in.
// The vision encode is fixed at 2048x2048 (one view, no tiling) and costs ~100 s on 12 CPU threads.
// The miner is an IDLE process: the stop block below is what the Scheduler acts on before launching.
module.exports = {
  name: 'unlimited-svg',
  version: '0.1.0',
  schema: 2,
  revision: 1,
  task: 'image-to-vector',
  tasks: ['image-to-vector'],
  advert: {
    what: 'A picture becomes an editable SVG: Baidu\'s Unlimited-SVG redraws the image as paths, gradients and groups instead of tracing pixels. One image in, one .svg out, on this node, nothing leaving the room.',
    time: 'measured on this node 2026-12-02. Vulkan (RX 6800): vision encode 4.0 s, ~110 tok/s - a full-complexity 1024x1024 crest lands in 100 s end to end. The same run on the CPU build cost 113.5 s of encode and ~18 tok/s, and never closed the document inside 30000 tokens.',
    karma: 3,
  },
  provider: {
    name: 'llama.cpp (patched: svg.patch)',
    repo: 'https://github.com/baidu/Unlimited-SVG',
    build: 'base ce94c097 + svg.patch (registers UnlimitedSVGForCausalLM -> deepseek and the single 2048x2048 view). build2 = CPU, build-vk = Vulkan.',
    backend: 'cpu | vulkan',
    launch: 'powershell -NoProfile -ExecutionPolicy Bypass -File C:/Users/User/make_svg/Make_SVG.ps1 -Image "{{image}}" -Tokens {{tokens}} -Temp {{temp}} -RepeatPenalty {{repeatPenalty}} -Threads {{threads}} -Engine "{{engine}}" -Model "{{weights}}"',
    probe: '{{engine}}/llama-mtmd-cli.exe --version',
    update: 'git pull the patched tree at ce94c097, reapply svg.patch, rebuild into a new build dir, repoint the engine variable',
    note: 'Upstream llama.cpp cannot open this GGUF at all: it refuses the "unlimitedsvg" projector. Greedy decoding (temp 0) collapses into coordinate loops on illustration; 0.35 with repeat-penalty 1.1 broke the loop on the HYDRA crest.',
  },
  models: [
    {
      family: 'Unlimited-SVG', quant: 'BF16', file: 'Unlimited-SVG-BF16.gguf',
      bytes: 5876426816, role: 'quality', vramGb: 6,
      note: 'F:/03-MODELS/llm, sha256 2144689c...4b3b verified. The reference exactly - no quant error. Default here because the card has 16 GB and the Q5_K_M failures are structural (broken XML), not cosmetic.',
    },
    {
      family: 'Unlimited-SVG', quant: 'Q8_0', file: 'Unlimited-SVG-Q8_0.gguf',
      bytes: 3125988640, role: 'quality', vramGb: 4,
      note: 'Not on disk yet. 96.86% next-token agreement with bf16, KL 0.0025 (author held-out). The fallback if bf16 tensors are unhappy on Vulkan.',
    },
    {
      family: 'Unlimited-SVG', quant: 'Q5_K_M', file: 'Unlimited-SVG-Q5_K_M.gguf',
      bytes: 2219057440, role: 'fast', vramGb: 3,
      note: 'F:/03-MODELS/llm. 92.30% agreement, KL 0.0194 - what produced the broken-XML run at temp 0.35.',
    },
    {
      family: 'Unlimited-SVG', quant: 'BF16 (vision projector)', file: 'mmproj-Unlimited-SVG-BF16.gguf',
      bytes: 867582080, role: 'required', vramGb: 1,
      note: 'The DeepEncoder projector. Without it the GGUF has no eyes; a non-bf16 backend converts it down.',
    },
  ],
  stop: {
    via: 'processwrapper',
    match: 'SRBMiner-MULTI|unMiner|standby-miner',
    port: 60130,
    signal: 'kill',
    how: 'The miner is an IDLE process, not a job. Before this service launches, the Scheduler kills every running row whose name matches through ProcessWrapper and refuses to start until the rows are gone and the miner API port is empty.',
    verify: 'GET :8125/api/processes shows no running row matching match, and port 60130 has no listener',
  },
  needs: { gpu: true, vramGb: 4, ramMb: 8000, cores: 12, diskGb: 3 },
  variables: {
    init: [
      { name: 'outDir', label: 'Output folder', type: 'text', default: 'C:/Users/User/make_svg/out' },
    ],
    input: [
      { name: 'image', label: 'Image to redraw', type: 'text', required: true, full: true,
        help: 'Absolute path. Long edge is padded to 2048x2048 on grey, alpha composited onto white, then the whole image is one view - no tiling.' },
      { name: 'engine', label: 'Engine build', type: 'select', default: 'C:/AI/builds/llamacpp-svg/build2/bin',
        options: ['C:/AI/builds/llamacpp-svg/build2/bin', 'C:/AI/builds/llamacpp-svg/build-vk/bin'],
        help: 'build2 is CPU-only (12 threads, ~18 tok/s). build-vk carries the Vulkan backend and runs on the RX 6800.' },
      { name: 'weights', label: 'Weights', type: 'select', default: 'F:/03-MODELS/llm/Unlimited-SVG-BF16.gguf',
        options: ['F:/03-MODELS/llm/Unlimited-SVG-BF16.gguf', 'F:/03-MODELS/llm/Unlimited-SVG-Q8_0.gguf', 'F:/03-MODELS/llm/Unlimited-SVG-Q5_K_M.gguf'],
        help: 'BF16 is the reference exactly. Q8_0 (3.1 GB) agrees with it on 96.9% of tokens, Q5_K_M (2.2 GB) on 92.3% - and the misses show up as broken XML (unclosed defs, stray tags), not as ugly drawing.' },
      { name: 'tokens', label: 'Token budget', type: 'number', default: 30000, min: 4000, max: 30000,
        help: 'The reference uses 30000. At 14000 a detailed crest is cut off mid-path with no closing tag.' },
      { name: 'temp', label: 'Temperature', type: 'number', default: 0.35, min: 0, max: 1,
        help: '0 is greedy and loops on illustration. 0.3-0.4 holds geometry and escapes the loop.' },
      { name: 'repeatPenalty', label: 'Repeat penalty', type: 'number', default: 1.1, min: 1, max: 1.5,
        help: 'Second brake behind temperature. 1.0 disables it.' },
      { name: 'threads', label: 'CPU threads', type: 'number', default: 12, min: 4, max: 16,
        help: 'Ignored once the engine is a GPU build.' },
    ],
    files: [],
  },
  output: {
    kind: 'file',
    location: 'C:/Users/User/make_svg/out - one .svg per run, timestamped',
    description: 'An editable SVG (groups + gradients + paths), plus the raw CLI log beside it for when the drawing stops early. The wrapper prints "WROTE <path>" so the Scheduler can attach the artifact to the job.',
  },
  pages: {
    ad: '<style>html,body{margin:0;background:#0d1117}.sv{font:14px/1.65 system-ui,-apple-system,Segoe UI,sans-serif;color:#d8dee9;background:#0d1117;padding:18px 24px 30px}.sv h1{font-size:21px;font-weight:600;margin:16px 0 2px;letter-spacing:-.01em}.sv h2{font-size:13px;font-weight:600;text-transform:uppercase;letter-spacing:.08em;color:#8fb3d9;margin:22px 0 6px}.sv .dim{color:#7d8998}.sv ul{margin:6px 0 6px 18px;padding:0}.sv li{margin:3px 0}.sv .num{font-variant-numeric:tabular-nums;color:#e6edf3}.sv .rule{height:1px;background:#1c232c;margin:18px 0}.sv p,.sv ul{max-width:720px}</style><div class="sv"><h1>Unlimited-SVG</h1><p class="dim">an image in, an editable drawing out &mdash; on this node</p><div class="rule"></div><h2>What it does</h2><p>Redraws a picture as SVG: paths, gradients, groups you can open and edit. Not a pixel trace &mdash; the model reads the image and writes the drawing, at a 2048&times;2048 view, so small text and thin strokes survive.</p><h2>Measured on this node</h2><ul><li>vision encode <span class="num">97&ndash;105 s</span> fixed, one view, no tiling</li><li>generation <span class="num">~18 tok/s</span> on 12 CPU threads</li><li>flat logo <span class="num">2&ndash;4 min</span> &middot; detailed crest <span class="num">~30 min</span> at 30000 tokens</li></ul><h2>Two knobs that matter</h2><ul><li><b>temperature</b> &mdash; 0 is greedy and loops on illustration; 0.3&ndash;0.4 holds geometry and escapes the loop</li><li><b>budget</b> &mdash; 30000 tokens. At 14000 a crest is cut off mid-path with no closing tag</li></ul><h2>The card</h2><p>The miner is an idle process: the Scheduler stops it through ProcessWrapper before this service launches, and the standby guard brings it back on its grace afterwards.</p></div>',
    inputs: '<style>html,body{margin:0;background:#0d1117}.sv{font:14px/1.65 system-ui,-apple-system,Segoe UI,sans-serif;color:#d8dee9;background:#0d1117;padding:18px 24px 30px}.sv h1{font-size:19px;font-weight:600;margin:10px 0 4px}.sv label{display:block;margin:14px 0 4px;color:#8fb3d9;font-size:12px;text-transform:uppercase;letter-spacing:.08em}.sv input{width:100%;max-width:720px;box-sizing:border-box;background:#11161d;border:1px solid #2a323d;border-radius:4px;color:#e6edf3;padding:8px 10px;font:13px ui-monospace,Consolas,monospace}.sv .hint{color:#7d8998;font-size:12px;margin-top:4px}</style><div class="sv"><h1>Redraw an image as SVG</h1><form><label for="image">Image path</label><input id="image" name="image" placeholder="C:/Users/User/pictures/crest.png" required><div class="hint">Absolute path. Long edge is padded to 2048&times;2048 on grey; transparency is composited onto white.</div><label for="tokens">Token budget</label><input id="tokens" name="tokens" value="30000" type="number" min="4000" max="30000"><label for="temp">Temperature</label><input id="temp" name="temp" value="0.35" type="number" step="0.05" min="0" max="1"><div class="hint">Below 0.2 the model starts repeating coordinates on detailed illustration.</div></form></div>',
  },
  library: 'unlimited-svg',
};
