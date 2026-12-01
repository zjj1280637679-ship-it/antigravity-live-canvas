import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  buildTheatricalScene,
  capLineDisplay,
  fastDiffLines,
  shouldIgnorePath,
} from '../server/stage-director.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

function walkFiles(dir, predicate = () => true) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ent.name === '.git' || ent.name === 'node_modules') continue;
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      out.push(...walkFiles(full, predicate));
    } else if (predicate(full)) {
      out.push(full);
    }
  }
  return out;
}

function runCaptureHook(payload, env) {
  return new Promise((resolve, reject) => {
    const child = execFile(
      process.execPath,
      [path.join(ROOT, 'hooks', 'capture.mjs')],
      { env: { ...process.env, ...env }, timeout: 10_000 },
      (err, stdout, stderr) => {
        if (err) {
          reject(new Error(`capture.mjs failed: ${err.message}\nstderr: ${stderr}`));
          return;
        }
        resolve({ stdout, stderr });
      }
    );
    child.stdin.end(JSON.stringify(payload));
  });
}

test('all JavaScript/ESM files pass node --check syntax validation', () => {
  const jsFiles = walkFiles(ROOT, (f) => /\.(m?js)$/i.test(f));
  assert.ok(jsFiles.length >= 10, `expected >= 10 JS files, found ${jsFiles.length}`);
  for (const file of jsFiles) {
    execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' });
  }
});

test('plugin, sidecar, hook, package, and extension manifests are schema-compliant', () => {
  const ALLOWED_PLUGIN_KEYS = new Set([
    'name',
    'displayName',
    'description',
    'version',
    'logo',
    'author',
    'homepage',
    'repository',
    'suggestedPrompts',
    'disabled',
  ]);

  const plugin = JSON.parse(fs.readFileSync(path.join(ROOT, 'plugin.json'), 'utf8'));
  assert.equal(plugin.name, 'live-canvas');
  for (const key of Object.keys(plugin)) {
    assert.ok(ALLOWED_PLUGIN_KEYS.has(key), `unexpected top-level key in plugin.json: ${key}`);
  }
  assert.ok(fs.existsSync(path.join(ROOT, plugin.logo)), `missing logo: ${plugin.logo}`);

  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.license, 'Apache-2.0');
  assert.equal(Object.keys(pkg.dependencies || {}).length, 0, 'must have zero runtime dependencies');

  const hooks = JSON.parse(fs.readFileSync(path.join(ROOT, 'hooks.json'), 'utf8'));
  assert.ok(hooks['live-canvas-capture']?.PostToolUse, 'hooks.json must register PostToolUse');
  assert.ok(hooks['live-canvas-capture']?.PreInvocation, 'hooks.json must register PreInvocation');
  assert.ok(hooks['live-canvas-capture']?.Stop, 'hooks.json must register Stop');

  const sidecar = JSON.parse(fs.readFileSync(path.join(ROOT, 'sidecars', 'canvas', 'sidecar.json'), 'utf8'));
  assert.equal(sidecar.command, 'node');
  assert.equal(sidecar.has_web_ui, true);
  assert.ok(fs.existsSync(path.join(ROOT, 'sidecars', 'canvas', sidecar.args[0])));

  const extDir = path.join(ROOT, 'extensions', 'pet-stage-fx');
  const ext = JSON.parse(fs.readFileSync(path.join(extDir, 'extension.json'), 'utf8'));
  assert.equal(ext.id, 'pet-stage-fx');
  for (const rel of [...(ext.styles || []), ...(ext.scripts || [])]) {
    assert.ok(!rel.includes('..') && !rel.startsWith('/'), `unsafe extension path: ${rel}`);
    assert.ok(fs.existsSync(path.join(extDir, rel)), `missing extension asset: ${rel}`);
  }
});

test('strict zero-coupling guard: parent plugin never references pet-stage-fx or specific pets', () => {
  const parentTargets = [
    path.join(ROOT, 'sidecars'),
    path.join(ROOT, 'hooks'),
    path.join(ROOT, 'server'),
    path.join(ROOT, 'skills'),
  ];
  const forbidden = /\b(pet-stage-fx|codespider|petStage|whale|spider|angel|skeleton|odm)\b/i;

  for (const dir of parentTargets) {
    for (const file of walkFiles(dir)) {
      const content = fs.readFileSync(file, 'utf8');
      const match = content.match(forbidden);
      assert.equal(
        match,
        null,
        `Zero-coupling violation in ${path.relative(ROOT, file)}: matched "${match?.[0]}"`
      );
    }
  }
});

test('privacy hygiene guard: no hardcoded local machine paths or credentials in repo', () => {
  const textExt = /\.(mjs|js|json|md|html|css|yml|yaml|svg)$/i;
  const selfPath = path.resolve(ROOT, 'tests', 'smoke.test.mjs');
  const forbiddenPatterns = [
    /[A-Za-z]:\\Users\\[^\\/\s]+\\/i,
    /\/Users\/[a-z0-9._-]+\/\.gemini/i,
    /OneDrive\\Desktop/i,
    /\bgh[opsu]_[A-Za-z0-9]{20,}\b/,
    /\bAIza[0-9A-Za-z_-]{20,}\b/,
  ];

  for (const file of walkFiles(ROOT, (f) => textExt.test(f))) {
    if (path.resolve(file) === selfPath) continue;
    const content = fs.readFileSync(file, 'utf8');
    for (const re of forbiddenPatterns) {
      const match = content.match(re);
      assert.equal(
        match,
        null,
        `Privacy guard triggered in ${path.relative(ROOT, file)}: matched ${re}`
      );
    }
  }
});

test('stage-director computes accurate diffs, bounded line caps, and ignore filters', () => {
  assert.equal(shouldIgnorePath('/repo/package-lock.json'), true);
  assert.equal(shouldIgnorePath('/repo/src/index.ts'), false);

  const longLine = 'a'.repeat(160);
  const capped = capLineDisplay(longLine, 60, 0);
  assert.ok(capped.length <= 60 && capped.endsWith('…'));

  const diff = fastDiffLines(['const a = 1;', 'const b = 2;'], ['const a = 1;', 'const b = 42;', 'export { a, b };']);
  assert.ok(diff.some((op) => op.type === 'del' && op.text === 'const b = 2;'));
  assert.ok(diff.some((op) => op.type === 'add' && op.text === 'const b = 42;'));

  const scene = buildTheatricalScene({
    absolutePath: '/workspace/demo/app.ts',
    workspacePaths: ['/workspace/demo'],
    toolName: 'edit_file',
    beforeText: 'export const x = 1;\nexport const y = 2;\n',
    afterText: 'export const x = 1;\nexport const y = 99;\n',
    stepIdx: 1,
    conversationId: 'conv-test',
  });
  assert.ok(scene, 'expected non-null theatrical scene');
  assert.equal(scene.file, 'app.ts');
  assert.deepEqual(scene.stats, { added: 1, removed: 1, distilled: false });
  assert.ok(Array.isArray(scene.beforeLines) && scene.beforeLines.includes('export const y = 2;'));
  assert.ok(Array.isArray(scene.afterLines) && scene.afterLines.includes('export const y = 99;'));
});

test('hooks/capture.mjs handles full lifecycle and 6-way parallel tool calls without corruption', async () => {
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'live-canvas-test-'));
  const dataDir = path.join(tmpBase, 'plugin_data');
  const workDir = path.join(tmpBase, 'workspace');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(workDir, { recursive: true });

  const convId = '11111111-2222-3333-4444-555555555555';
  const env = { PLUGIN_DATA: dataDir, PLUGIN_ROOT: ROOT };

  try {
    // Prepare sample workspace files
    const readFile = path.join(workDir, 'alpha.js');
    const editFile = path.join(workDir, 'beta.js');
    const writeFile = path.join(workDir, 'gamma.js');
    fs.writeFileSync(readFile, 'export const alpha = 1;\nexport const ready = true;\n', 'utf8');
    fs.writeFileSync(editFile, 'export function greet() {\n  return "hello live-canvas";\n}\n', 'utf8');
    fs.writeFileSync(writeFile, 'export const created = [1, 2, 3];\n', 'utf8');

    // 1. PreInvocation
    const pre = await runCaptureHook(
      { hookEventName: 'PreInvocation', conversationId: convId, invocationNum: 1, lastUserInput: 'Test live canvas' },
      env
    );
    assert.equal(pre.stdout.trim(), '{}');

    const stateAfterPre = JSON.parse(fs.readFileSync(path.join(dataDir, 'turn_state.json'), 'utf8'));
    assert.equal(stateAfterPre[convId]?.status, 'running');
    assert.equal(stateAfterPre[convId]?.activity?.phase, 'thinking');

    // 2. 6-way parallel PostToolUse calls (mix of read, edit, write, command, search, web)
    const parallelPayloads = [
      {
        hookEventName: 'PostToolUse',
        conversationId: convId,
        cwd: workDir,
        workspacePaths: [workDir],
        stepIdx: 1,
        toolCall: { name: 'read_file', args: { Path: readFile } },
      },
      {
        hookEventName: 'PostToolUse',
        conversationId: convId,
        cwd: workDir,
        workspacePaths: [workDir],
        stepIdx: 2,
        toolCall: {
          name: 'edit_file',
          args: {
            Path: editFile,
            Target: 'return "hello";',
            Replacement: 'return "hello live-canvas";',
          },
        },
      },
      {
        hookEventName: 'PostToolUse',
        conversationId: convId,
        cwd: workDir,
        workspacePaths: [workDir],
        stepIdx: 3,
        toolCall: { name: 'write_file', args: { Path: writeFile, Content: 'export const created = [1, 2, 3];\n' } },
      },
      {
        hookEventName: 'PostToolUse',
        conversationId: convId,
        cwd: workDir,
        stepIdx: 4,
        toolCall: { name: 'run_command', args: { CommandLine: 'npm test' } },
      },
      {
        hookEventName: 'PostToolUse',
        conversationId: convId,
        cwd: workDir,
        stepIdx: 5,
        toolCall: { name: 'grep_search', args: { Query: 'LiveCanvasHost' } },
      },
      {
        hookEventName: 'PostToolUse',
        conversationId: convId,
        cwd: workDir,
        stepIdx: 6,
        toolCall: { name: 'search_web', args: { query: 'antigravity sidecar plugin' } },
      },
    ];

    const results = await Promise.all(parallelPayloads.map((p) => runCaptureHook(p, env)));
    for (const r of results) {
      assert.equal(r.stdout.trim(), '{}');
    }

    const scenesPath = path.join(dataDir, 'scenes.jsonl');
    assert.ok(fs.existsSync(scenesPath), 'scenes.jsonl should be created');
    const lines = fs
      .readFileSync(scenesPath, 'utf8')
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    assert.equal(lines.length, 3, `expected 3 captured scenes (1 inspect + 2 edits), got ${lines.length}`);

    const scenes = lines.map((l) => JSON.parse(l));
    const seqSet = new Set(scenes.map((s) => s.seq));
    assert.equal(seqSet.size, 3, 'all captured scene seq numbers must be unique under concurrency');
    assert.ok(scenes.some((s) => s.sceneType === 'inspect' && s.file === 'alpha.js'));
    assert.ok(scenes.some((s) => s.sceneType === 'edit' && s.file === 'beta.js'));
    assert.ok(scenes.some((s) => s.sceneType === 'edit' && s.file === 'gamma.js'));

    // 3. Stop
    await runCaptureHook({ hookEventName: 'Stop', conversationId: convId }, env);
    const stateAfterStop = JSON.parse(fs.readFileSync(path.join(dataDir, 'turn_state.json'), 'utf8'));
    assert.equal(stateAfterStop[convId]?.status, 'stopped');
    assert.equal(stateAfterStop[convId]?.activity, null);
  } finally {
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
});

test('hooks/capture.mjs never misattributes a USER_INPUT root conversation to its own child subagent', async () => {
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'live-canvas-root-test-'));
  const brainDir = path.join(tmpBase, 'brain');
  const dataDir = path.join(tmpBase, 'plugin_data', 'live-canvas');
  const rootConv = 'aaaaaaaa-1111-2222-3333-444444444444';
  const childConv = 'bbbbbbbb-5555-6666-7777-888888888888';

  try {
    // Root user conversation with USER_INPUT on L1 AND a child subagent reply inside messages/
    const rootLogs = path.join(brainDir, rootConv, '.system_generated', 'logs');
    const rootMsgs = path.join(brainDir, rootConv, '.system_generated', 'messages');
    fs.mkdirSync(rootLogs, { recursive: true });
    fs.mkdirSync(rootMsgs, { recursive: true });
    const rootTranscript = path.join(rootLogs, 'transcript.jsonl');
    fs.writeFileSync(
      rootTranscript,
      JSON.stringify({ step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', content: '<USER_REQUEST>hello</USER_REQUEST>' }) + '\n',
      'utf8'
    );
    fs.writeFileSync(
      path.join(rootMsgs, '001.json'),
      JSON.stringify({ id: 'm1', recipient: rootConv, sender: childConv }),
      'utf8'
    );

    // Child subagent conversation with SYSTEM_MESSAGE sender=rootConv on L1
    const childLogs = path.join(brainDir, childConv, '.system_generated', 'logs');
    fs.mkdirSync(childLogs, { recursive: true });
    const childTranscript = path.join(childLogs, 'transcript.jsonl');
    fs.writeFileSync(
      childTranscript,
      JSON.stringify({ step_index: 0, source: 'SYSTEM', type: 'SYSTEM_MESSAGE', content: `[Message] sender=${rootConv}` }) + '\n',
      'utf8'
    );

    const env = { PLUGIN_DATA: dataDir, PLUGIN_ROOT: ROOT };

    await runCaptureHook(
      { hookEventName: 'PreInvocation', conversationId: rootConv, transcriptPath: rootTranscript, invocationNum: 1 },
      env
    );
    await runCaptureHook(
      { hookEventName: 'PostToolUse', conversationId: childConv, transcriptPath: childTranscript, toolCall: { name: 'grep_search', args: { Query: 'test' } } },
      env
    );

    const states = JSON.parse(fs.readFileSync(path.join(dataDir, 'turn_state.json'), 'utf8'));
    assert.equal(states[childConv], undefined, 'child subagent must NOT become a root key in turn_state.json');
    assert.equal(states[rootConv]?.status, 'running', 'root user conversation must retain authoritative turn_state key');
    assert.equal(states[rootConv]?.lastConvId, childConv, 'child subagent activity should roll up into root conversation');
  } finally {
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
});

test('hooks/capture.mjs preserves literal $&/$1 in edit diffs, formats call_mcp_tool, ignores blank inspect files, and aligns phases with gemini-neon', async () => {
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'live-canvas-reg-test-'));
  const dataDir = path.join(tmpBase, 'plugin_data');
  const workDir = path.join(tmpBase, 'workspace');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(workDir, { recursive: true });

  const convId = 'cccccccc-1111-2222-3333-444444444444';
  const env = { PLUGIN_DATA: dataDir, PLUGIN_ROOT: ROOT };

  try {
    // 1. Literal $& and $1 in Target must NOT be expanded by String.prototype.replace
    const regexFile = path.join(workDir, 'escape.js');
    fs.writeFileSync(regexFile, 'export const out = src.replace(/a/g, "fixed");\n', 'utf8');
    await runCaptureHook(
      {
        hookEventName: 'PostToolUse',
        conversationId: convId,
        cwd: workDir,
        workspacePaths: [workDir],
        stepIdx: 1,
        toolCall: {
          name: 'edit_file',
          args: {
            Path: regexFile,
            Target: 'src.replace(/a/g, "$&-$1-$$")',
            Replacement: 'src.replace(/a/g, "fixed")',
          },
        },
      },
      env
    );

    // 2. Blank-only file read_file must NOT produce a noisy empty inspect scene
    const blankFile = path.join(workDir, 'blank.txt');
    fs.writeFileSync(blankFile, '   \n\t\n  \n', 'utf8');
    await runCaptureHook(
      {
        hookEventName: 'PostToolUse',
        conversationId: convId,
        cwd: workDir,
        workspacePaths: [workDir],
        stepIdx: 2,
        toolCall: { name: 'read_file', args: { Path: blankFile } },
      },
      env
    );

    // 3. call_mcp_tool should emit clean mcp phase + readable server/tool label
    await runCaptureHook(
      {
        hookEventName: 'PostToolUse',
        conversationId: convId,
        cwd: workDir,
        stepIdx: 3,
        toolCall: {
          name: 'call_mcp_tool',
          args: { ServerName: 'chrome-devtools', ToolName: 'take_snapshot' },
        },
      },
      env
    );

    const scenes = fs
      .readFileSync(path.join(dataDir, 'scenes.jsonl'), 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l));
    assert.equal(scenes.length, 1, 'blank inspect file must be ignored, leaving only the edit scene');
    assert.ok(
      scenes[0].beforeLines.some((l) => l.includes('"$&-$1-$$"')),
      `expected literal $&/$1/$$ preserved in beforeLines, got: ${JSON.stringify(scenes[0].beforeLines)}`
    );

    const ts = JSON.parse(fs.readFileSync(path.join(dataDir, 'turn_state.json'), 'utf8'));
    assert.equal(ts[convId]?.activity?.phase, 'mcp');
    assert.ok(ts[convId]?.activity?.label?.includes('chrome-devtools/take_sn'));

    // 4. Phase contract check: every phase checked in gemini-neon.js must exist in hooks/capture.mjs
    const captureSrc = fs.readFileSync(path.join(ROOT, 'hooks', 'capture.mjs'), 'utf8');
    const neonSrc = fs.readFileSync(path.join(ROOT, 'extensions', 'pet-stage-fx', 'pets', 'gemini-neon.js'), 'utf8');
    const emittedPhases = new Set([...captureSrc.matchAll(/phase:\s*'([a-z]+)'/g)].map((m) => m[1]));
    const checkedPhases = [...neonSrc.matchAll(/activityPhase\s*===\s*'([a-z]+)'/g)].map((m) => m[1]);
    assert.ok(checkedPhases.length >= 5, 'expected gemini-neon to inspect activityPhase');
    for (const p of checkedPhases) {
      assert.ok(emittedPhases.has(p), `gemini-neon checks unknown phase "${p}" not emitted by hooks/capture.mjs`);
    }
  } finally {
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
});
