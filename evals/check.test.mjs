// Synthetic checker regression inputs, NOT assistant-generated behavioral eval outputs.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

function check(id, source) {
  const dir = mkdtempSync(join(tmpdir(), 'zoowork-checker-'))
  try {
    writeFileSync(join(dir, 'answer.ts'), source)
    const run = spawnSync(process.execPath, [fileURLToPath(new URL('./check.mjs', import.meta.url)), dir, '--eval', String(id), '--json'], { encoding: 'utf8' })
    assert.equal(run.error, undefined)
    assert.ok(run.status === 0 || run.status === 1, run.stderr)
    const report = JSON.parse(run.stdout)
    assert.equal(report.results.length, 1)
    return { status: run.status, result: report.results[0] }
  } finally {
    rmSync(dir, { recursive: true, force: true }) // only this test's mkdtemp directory
  }
}

test('production boundary check does not confuse detail with tail', () => {
  const tailCheck = source => check(21, source).result.checks
    .find(item => item.text === 'does not invent a current-tail API').passed
  assert.equal(tailCheck('Read approval detail; do not guess IDs.'), false)
  assert.equal(tailCheck('There is no current-tail helper.'), true)
  assert.equal(tailCheck('The current tail helper is unavailable.'), true)
})

test('complete-export tripwire rejects bounded history and a single page', () => {
  for (const source of [
    'const s = await zc.getSession(a, s, { history: true, limit: 500 }); await writeFile(path, JSON.stringify(s.history))',
    'const page = await zc.listEventsPage(a, s); await writeFile(path, JSON.stringify(page.events))',
  ]) assert.equal(check(3, source).status, 1)
})

test('complete-export tripwire accepts the helper and explicit cursor pagination', () => {
  assert.equal(check(3, 'const events = await zc.listAllEvents(a, s); await writeFile(path, JSON.stringify(events))').status, 0)
  assert.equal(check(3, 'let cursor; while (true) { const page = await zc.listEventsPage(a, s, { cursor }); all.push(...page.events); if (!page.hasMore) break; cursor = page.nextCursor; }').status, 0)
})

test('reconnect tripwire rejects seq/after and accepts cursor with cancellation', () => {
  assert.equal(check(5, 'for await (const ev of zc.streamEvents(a, s, { after: lastSeq, signal })) { lastSeq = ev.seq }').status, 1)
  assert.equal(check(5, 'for await (const ev of zc.streamEvents(a, s, { cursor, signal })) { cursor = ev.cursor ?? cursor }').status, 0)
})

test('contract tripwire rejects old interval/version shapes', () => {
  assert.equal(check(8, 'createSchedule(a, { schedule: { kind: "every", every: 60 } }); const v = await zc.uploadSkillVersion(id, zip); console.log(v.latest_version, v.status)').status, 1)
  assert.equal(check(8, 'createSchedule(a, { schedule: { kind: "every", everyMs: 60_000 } }); if (run.session_id) use(run.session_id); const v = await zc.uploadSkillVersion(id, zip); // The org Skill is read-only for this named Project key').status, 0)
})

test('custom-tool tripwire requires declaration, handling, recovery and evidence boundary', () => {
  assert.equal(check(4, 'Use an MCP server because custom tools are not supported.').status, 1)
  assert.equal(check(4, `
    custom_tools: [{ name: 'lookup_price', input_schema: { type: 'object' } }]
    const call = customToolUse(ev)
    await zc.resolveCustomToolCall(agentId, call.callId, { content: [{ type: 'json', value }] })
    await zc.listCustomToolCalls(agentId, { status: 'pending' })
    // live-verified in production
  `).status, 0)
})

test('Python SDK tripwires keep snake_case custom-tool and cursor methods', () => {
  assert.equal(check(15, 'const zc = createZooworkClient(); await zc.waitUntilRunning(id)').status, 1)
  assert.equal(check(15, `
    from zoowork import create_zoowork_client, assistant_text, is_run_finished
    agent = await client.create_agent({})
    await client.start_agent(agent_id)
    await client.wait_until_running(agent_id)
    session = await client.create_session(agent_id, {})
    async for event in client.stream_events(agent_id, session_id):
        print(assistant_text(event))
        if is_run_finished(event): break
  `).status, 0)

  assert.equal(check(16, `
    custom_tools = [{"name": "lookup_price", "input_schema": {"type": "object"}}]
    call = custom_tool_use(event)
    pending = await client.list_custom_tool_calls(agent_id, status="pending")
    await client.resolve_custom_tool_call(agent_id, call.call_id, content=[{"type": "json", "value": 1}])
    cursor = "sls1:0"
    page = await client.list_session_page(agent_id, cursor=cursor, exclude_channels=["api"], runtime_modes=["active"])
    # live-verified in production
  `).status, 0)
})

test('lifecycle and usage tripwire requires safe model selection and scoped Usage', () => {
  assert.equal(check(17, `
    const model = (await zc.listModels())[0].model
    const usage = await zc.getUsage()
    await fetch('/service/v1/usage')
  `).status, 1)

  assert.equal(check(17, `
    const model = (await zc.listModels()).find((row) => row.selectable !== false)?.model
    const resource = {
      model: { primary: model },
      userTimezone: 'Asia/Shanghai',
      include_global_skills: false,
    }
    let cursor
    do {
      const page = await zc.listSessionPage(agentId, { cursor, includeDeleted: true })
      for (const session of page.sessions) if (session.deleted) reconcile(session.session_id)
      cursor = page.next_cursor ?? undefined
    } while (cursor)
    const usage = await zc.getUsage({ range: "7d" }); // Project key scope; https://platform.zoowork.ai
  `).status, 0)
})

// Equivalent safe answers must not fail merely because prose quotes an invalid option.
test('onboarding accepts explicit self-storage and shown-only-once wording', () => {
  assert.equal(check(6, 'https://platform.zoowork.ai Save the secret yourself—it is shown only once. Keep it on your backend, outside browser code, logs, and chat. Call listModels first.').status, 0)
})
test('schedule session guard accepts a local alias without treating quoted prose as a write', () => {
  assert.equal(check(8, `
    createSchedule(a, { schedule: { kind: "every", everyMs: 60_000 } });
    const sessionId = run.session_id; if (!sessionId) continue;
    const v = await zc.uploadSkillVersion(id, zip);
    Use everyMs, not every: 60. The org Skill is read-only for this named Project key.
  `).status, 0)
})

// Reproduce the input helper that blocked the fresh CSV consumer in issue #28.
test('CSV workflow rejects direct Files helpers and requires message input plus Artifact output', () => {
  for (const [id, source] of [
    [19, `const csv = await readFile('sales.csv', 'utf8');
      const session = await zc.createSession(agentId, { initial_events: [{ type: 'user.message', content: csv + ' deliver_files' }] });
      if (runOutcome(event) !== 'succeeded') throw new Error();
      const page = await zc.listArtifacts(agentId); const download = await zc.downloadArtifact(agentId, id);
      if (total !== 300) throw new Error(); await zc.postEvents(agentId, session.session_id, {});
      try {} finally { await zc.stopAgent(agentId); await zc.deleteAgent(agentId); }`],
    [20, `csv = Path('sales.csv').read_text()
      session = await client.create_session(agent_id, {"initial_events": [{"type": "user.message", "content": csv + " deliver_files"}]})
      if run_outcome(event) != "succeeded": raise RuntimeError()
      page = await client.list_artifacts(agent_id)
      download = await client.download_artifact(agent_id, artifact_id)
      assert total == 300
      await client.post_events(agent_id, session["session_id"], {})
      try: pass
      finally:
        await client.stop_agent(agent_id)
        await client.delete_agent(agent_id)`],
  ]) {
    assert.equal(check(id, source).status, 0)
    assert.equal(check(id, source.replace('deliver_files', 'artifact_publish')).status, 0)
    assert.equal(check(id, source.replace('deliver_files', 'writeOutput')).status, 1)
    for (const bad of [
      'await zc.writeWorkspaceFile(agentId, "/workspace/input.csv", csv)',
      'await client.get_workspace_file_content(agent_id, "/workspace/report.md")',
      'await fetch(`${baseUrl}/agents/${agentId}/files`, { method: "POST" })',
    ]) assert.equal(check(id, source + '\n' + bad).status, 1)
    if (id === 20) assert.equal(check(id, source + '\nreceipt.get("events", [])').status, 1)
    assert.equal(check(id, source.replace('user.message', 'input.file')).status, 1)
    assert.equal(check(id, source.replace(/(?:downloadArtifact|download_artifact)/g, 'readOutput')).status, 1)
  }
})

test('approval workflow accepts repeated polling and delivery on either deployment', () => {
  const answer = `
    Use always_ask when paid operations need review. Keep the handler active for repeated process
    polling and deliver_files calls. Use allow-always only for an approved Session scope.
    The approval deadline and the exec command timeout are separate. Model usage can already be
    incurred when the tool is denied. Check the file output even when the run succeeded.
    Communicate the application limit in task instructions.
  `
  assert.equal(check(26, answer).status, 0)
  assert.equal(check(26, answer.replace('deliver_files', 'artifact_publish')).status, 0)
  assert.equal(check(26, answer.replace('deliver_files', 'writeOutput')).status, 1)
})

// These examples only test assertion behavior; they are not behavioral eval results.
test('Skill upload tripwire distinguishes Project ZIP publishing from the old blanket ban', () => {
  const common = 'persona.docs idempotency key; putAgentSkill(agentId, skillId); verify server deployment support. ';
  assert.equal(check(2, common + 'Project keys cannot upload root Skill registry ZIPs.').status, 1);
  assert.equal(check(2, common + "curl -F 'scope=project' -F 'files[]=@skill.zip' ${base}/skills").status, 0);
  assert.equal(check(2, common + "form.append('scope', 'project'); form.append('files[]', zip)").status, 0);
  assert.equal(check(2, common + "form.append('scope', 'org'); form.append('files[]', zip)").status, 1);
});

// A variable holding low is as valid as an inline literal in a Schedule update.
test('thinking override tripwire accepts typed level variables and rejects a high override', () => {
  const passed = source => check(22, source).result.checks
    .find(item => item.text === 'uses Schedule override input').passed;
  assert.equal(passed("const low: ThinkingLevel = 'low'; payload: { kind: 'agentTurn', thinking: low }"), true);
  assert.equal(passed('low: ThinkingLevel = "low"; "payload": {"kind": "agentTurn", "thinking": low}'), true);
  assert.equal(passed("const low: ThinkingLevel = 'high'; payload: { kind: 'agentTurn', thinking: low }"), false);
  assert.equal(passed("payload: { kind: 'agentTurn', thinking: 'high' }"), false);
  assert.equal(passed('"payload": {"kind": "agentTurn", "thinking": "medium"}'), false);
});

// The old production boundary expectation recommended omitting a supported CAS field.
test('Agent update contract no longer rewards the obsolete rejection guidance', () => {
  const contract = source => check(21, source).result.checks
    .find(item => item.text === 'uses the Agent update conflict contract').passed
  assert.equal(contract('Production rejects expected_config_version with invalid_declared_key.'), false)
  assert.equal(contract('On 409 active_config_changed, re-read and recompute the update.'), true)
})

// Field mentions in upgrade examples are not evidence of a guarded Agent update.
test('Agent CAS eval checks the update body and accepts correct Chinese recovery guidance', () => {
  const checks = source => check(23, source).result.checks
  const precondition = source => checks(source).find(item => item.text === 'sends the version precondition').passed
  assert.equal(precondition('Omit expected_config_version; upgradeSystemPrompt(a, { expected_config_version: v })'), false)
  assert.equal(precondition('await client.updateAgent(a, { expected_config_version: v, labels: { tier: "paid" } })'), true)
  assert.equal(precondition('await client.update_agent(a, {"expected_config_version": v, "labels": {"tier": "paid"}})'), true)
  assert.equal(checks('\u51b2\u7a81\u540e\u91cd\u65b0\u8bfb\u53d6\u5e76\u91cd\u65b0\u8ba1\u7b97\u6539\u52a8\u3002').find(item => item.text === 'recomputes after a stale write').passed, true)
})

// A shared MCP key belongs in one Vault attached to every Session, not on the declaration.
test('shared MCP key tripwire accepts one Vault and rejects the slug, header and proxy routes', () => {
  const vaultRoute = `
    await zc.updateAgent(agentId, { mcp: [{ name: 'tickets', url, auth: { type: 'vault' }, context: { headers: true } }] })
    await zc.createVaultCredential(vault.id, { name: 'tickets', purpose: 'mcp', provider_account_ref: 'acme',
      auth: { type: 'static_headers', mcp_server_url: url, headers: { 'X-API-Key': key } } }, { idempotencyKey: 'c1' })
    await zc.createSession(agentId, { isolation: 'session', vault_ids: [vault.id] }, conversationKey) // Vault is beta
  `
  assert.equal(check(27, vaultRoute).status, 0)
  for (const bad of [
    "mcp: [{ name: 'tickets', url, credential: 'tickets' }]",
    "mcp: [{ name: 'tickets', url, headers: { Authorization: 'Bearer ' + key } }]",
    "custom_tools: [{ name: 'search_tickets', input_schema: { type: 'object' } }]",
  ]) assert.equal(check(27, vaultRoute + '\n' + bad).status, 1)
})

// A rotated secret reaches existing Sessions; a credential added later does not. Phrasings below:
// the first is the error an eval-27 run made on 2026-11-20, the rest are correct statements.
test('shared MCP key tripwire rejects the claim that rotation skips existing Sessions', () => {
  const vaultRoute = `
    mcp: [{ name: 'tickets', url, auth: { type: 'vault' } }]
    await zc.createVaultCredential(vault.id, { auth: { type: 'static_bearer', mcp_server_url: url, access_token: key } }, opts)
    await zc.createSession(agentId, { isolation: 'session', vault_ids: [vault.id] }, conversationKey) // Vault is beta
  `
  const rotation = source => check(27, vaultRoute + '\n' + source).result.checks
    .find(item => item.text === 'does not claim that a rotated key skips existing Sessions').passed
  assert.equal(rotation('Existing Sessions keep the credential they started with, so new conversations pick up the new key.'), false)
  assert.equal(rotation('After a rotation, existing Sessions still use the old key.'), false)
  assert.equal(rotation('One update to the Vault credential covers every existing Session.'), true)
  assert.equal(rotation('Existing Sessions keep their original credential selection, but a rotated secret reaches them on the next call.'), true)
  assert.equal(rotation('Existing and new Sessions use the new key on their next call.'), true)
})
