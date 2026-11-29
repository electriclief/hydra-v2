// hermes — the agent runtime, installed per node and pointed at a brain.
// This file is a STARTING STATE, not a rulebook: the operator overrides anything here, and nothing is a gate.
module.exports = {
  name: 'hermes',
  version: '0.1.0',
  task: 'agent-runtime',
  tasks: ['agent-runtime', 'agent-orchestration', 'tool-use'],

  advert: {
    what: 'Hermes on a node: the agent runtime, ready to start, with its brain chosen on purpose. The service installs or updates it from git over SSH, starts it as a Windows task, and reports the one thing that actually decides what an agent is — whether the model behind it is a LOCAL llama.cpp on this box or a cloud provider.',
    time: 'a clean clone plus install is a few minutes over the LAN; an update is one fetch and a pip install; starting is seconds',
    karma: 8,
  },

  provider: {
    name: 'Hermes Agent',
    build: '0.23.5 · a428f5344f7',
    backend: 'git + python',
    repo: 'https://github.com/NousResearch/hermes-agent.git',
    launch: 'hermes',
    probe: 'hermes --version, then read model.provider / model.base_url out of config.yaml',
    note: 'The node keeps its own config.yaml under %LOCALAPPDATA%\\hermes; the install lives at C:/AI/hermes/hermes-agent. HermesService (:8151) is the module that does the work, this file is the definition another node can start from.',
    update: 'git reset --hard origin/main + pip install -e  — one button per node, and the node reports the sha it landed on',
  },

  // THE BRAIN is the llama-chat service's weights; this service does not ship weights, it points at them.
  models: [],
  noWeights: true,   // the launch names no {{model}}; refusing it for missing weights would refuse the chain itself
  brainNote: 'A local brain is an ADDRESS fact: if model.base_url in the node config points at 127.0.0.1, localhost or a 192.168 address, the picked model is a llama.cpp GGUF on some box in the house. Anything else is a cloud provider and is reported as such.',

  // WHAT MUST BE UP FIRST. A local brain is a llama.cpp on THIS box, so the agent cannot start before the model
  // server does; with a cloud provider there is nothing to raise. The Scheduler reads this, closes the Idle Service
  // through ProcessWrapper, starts llama-chat, proves it with /health, and only then launches hermes - one intent,
  // no hand-waving. `when` is read against this node's profile first, then the default below.
  requires: [
    { service: 'llama-chat', when: 'localModel:local', why: 'the brain is a GGUF served by llama.cpp on this node' },
  ],

  needs: { gpu: false, ramMb: 512, cores: 1, diskGb: 2 },
  whenItDoesNotFit: 'Hermes itself fits anywhere a Python 3.11–3.14 runs — the constraint is the brain, not the agent. A node with no Python cannot be installed over this service (it says NO_PYTHON and names the missing piece); a node with no GGUF can still run, but only against a cloud provider or a llama.cpp on another node.',

  variables: {
    init: [
      { name: 'installDir', label: 'Install directory', type: 'text', default: 'C:/AI/hermes/hermes-agent', muted: true, help: 'Where the clone lives on the node.' },
      { name: 'repo', label: 'Repo', type: 'text', default: 'https://github.com/NousResearch/hermes-agent.git', muted: true, help: 'The source of every install and update.' },
      { name: 'taskName', label: 'Windows task', type: 'text', default: 'hermes-service', muted: true, help: 'The task this service creates and starts on the node.' },
      { name: 'stateUrl', label: 'State', type: 'text', default: 'http://192.168.1.123:8127', muted: true, help: 'The LAN controller whose State receives hermes.service and node.<ref>.hermes.' },
    ],
    input: [
      {
        name: 'localModel',
        label: 'The brain (local GGUF, or a cloud provider)',
        type: 'select',
        default: 'local',
        options: ['local', 'cloud'],
        help: 'local means the node config points at a llama.cpp (loopback or LAN); cloud means a hosted provider. The service reports which one is ACTUALLY picked — this is the variable that answers "is a local model chosen on this node?".',
      },
      { name: 'action', label: 'Action', type: 'select', default: 'status', options: ['status', 'install', 'update', 'start', 'stop'], help: 'install/update clone and pip-install; start runs the task; status only reads.' },
      { name: 'note', label: 'Note', type: 'text', default: 'hermes ready', muted: true, full: true, help: 'Recorded with the request.' },
    ],
    files: [],
  },

  modes: [
    {
      name: 'node-ready',
      fits: { ramMbMin: 512, note: 'any Windows node with git and Python 3.11+; the brain fits separately' },
      karma: 8,
      install: {
        steps: [
          'On the node: git clone --depth 1 https://github.com/NousResearch/hermes-agent.git C:/AI/hermes/hermes-agent',
          'python -m pip install -e C:/AI/hermes/hermes-agent',
          'Point the brain: hermes model, or edit model.provider/model.base_url/model.default in %LOCALAPPDATA%\\hermes\\config.yaml',
          'Start it: schtasks /run /tn hermes-service (HermesService creates the task on first start)',
          'Prove it: GET http://<node>:8151 is not needed — the node answers through hermes.service in State',
        ],
        note: 'The module does steps 1–2 and 4 with one call per node; steps 3 stays a decision, because choosing the brain is the operator call.',
      },
    },
  ],

  output: { kind: 'runtime', location: 'on the node, installed at C:/AI/hermes/hermes-agent', description: 'an agent runtime that can be pointed at a local llama.cpp or a cloud provider; its state is published as node.<ref>.hermes' },
  update: {
      "source": {
          "repo": "NousResearch/hermes-agent",
          "ref": "main"
      },
      "check": "pip index versions hermes-agent 2>/dev/null | head -1",
      "steps": [
          {
              "id": "code",
              "do": "install the new build into the same environment",
              "verify": "hermes --version"
          },
          {
              "id": "config",
              "do": "re-read config.yaml instead of assuming provider/model survived",
              "verify": "hermes --version && read model.provider / model.base_url out of config.yaml"
          },
          {
              "id": "prove",
              "do": "run one query end to end",
              "verify": "a one-shot answer comes back from the configured provider"
          }
      ],
      "rollback": "reinstall the previous version into the same environment — an update never touches config.yaml",
      "verified": null,
      "note": "WHEN is the operator's call: a running agent loses its turn, so update between sessions."
  },

  gui: { kind: 'url', value: 'http://127.0.0.1:8151/', note: 'HermesService: per-node install/running/brain status for the whole fleet' },

  pages: {
    ad: `<div class="sv">
  <h1>Hermes, on the node</h1>
  <p class="dim">The agent runtime itself — installed from git, started as a task, and pointed at a brain you chose.</p>
  <div class="rule"></div>
  <h2>What it does</h2>
  <ul>
    <li>Installs or updates Hermes on a node over SSH (clone / reset, then <span class="k">pip install -e</span>).</li>
    <li>Starts it as the <span class="k">hermes-service</span> task on that node, and can stop it.</li>
    <li>Reads the node's own <span class="k">config.yaml</span> and reports whether the picked brain is a <b>local GGUF</b> or a cloud provider — the variable that decides what the agent costs and where it thinks.</li>
  </ul>
  <h2>Where it reports</h2>
  <p>State: <span class="k">hermes.service</span> for the fleet and <span class="k">node.&lt;ref&gt;.hermes</span> per node. The Menu tree and any small model read the same rows.</p>
</div>`,
    inputs: `<div class="sv">
  <h1>Install Hermes</h1>
  <p class="dim">One node per request. The node reports what it did — a missing git or python is named, not swallowed.</p>
  <h2>What you choose</h2>
  <ul>
    <li><b>Action</b> — status (read only), install (first time), update (fetch + reset), start, stop.</li>
    <li><b>The brain</b> — local (a llama.cpp on this box or the LAN) or cloud. The service reports which one is actually picked; choosing it is still yours.</li>
  </ul>
  <h2>What the node needs</h2>
  <p>git and Python 3.11–3.14 for install/update. Starting needs only the task, which this service creates on first start.</p>
</div>`,
  },
};
