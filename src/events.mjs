import { proposeMission } from './mission-proposals.mjs'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { clean, check, line, now, redact, which } from './common.mjs'
import { findSpace } from './spaces.mjs'
import { submit } from './jobs.mjs'

// An adapter supplies plain notification data, never executable options or an approval.
export function receive(store, source, envelope) {
  check(/^[a-z][a-z0-9_-]{0,24}$/.test(source), '事件来源无效')
  const key = line(envelope.key, 241)
  check(key && key.length <= 240 && (envelope.goal || line(envelope.title)), '缺少事件标识或标题')
  if (envelope.goal!==undefined) {
    check(!envelope.task,'请单独提交目标提议')
    return proposeMission(store,{source,key,goal:envelope.goal})
  }
  return store.tx(() => {
    const id = store.emit({ source, key, title: envelope.title, body: envelope.body,
      kind: envelope.task ? 'proposal' : 'message' })
    if (!id) return null
    if (envelope.task) {
      const { prompt, space, agent } = envelope.task
      try { return submit(store, { prompt, space, agent, origin: source, event: id }) }
      catch (error) {
        store.run("UPDATE events SET kind='message',title=? WHERE id=?", '需手动处理 · ' + line(redact(error.message)), id)
      }
    }
    return { event: id }
  })
}
export function parseDispatch(text) {
  const match = clean(text, 6500).match(/^(?:(?:#([a-z][\w-]{0,39}))\s+)?(?:@([a-z][\w-]{0,24})\s+)?([\s\S]+)$/u)
  check(match, '请输入任务内容')
  return { space: match[1], agent: match[2], prompt: match[3].trim() }
}

// lark-cli's projected NDJSON and the official SDK's event envelope.
export function feishuMessage(raw, config) {
  if (!config.enabled || !raw || typeof raw !== 'object') return
  const viaSdk = raw.header?.event_type === 'im.message.receive_v1'
  if (!viaSdk && raw.type !== 'im.message.receive_v1') return
  const msg = viaSdk ? raw.event?.message : raw
  const from = viaSdk ? raw.event?.sender : raw
  const id = viaSdk ? from?.sender_id?.open_id : from?.sender_id
  if (from?.sender_type !== 'user' || !id || !config.users.includes(id)) return
  if (!msg?.message_id || typeof msg.message_id !== 'string' || !msg.chat_id) return
  if (!['group', 'p2p'].includes(msg.chat_type)) return
  // Group chats always need their own allowlist. When supplied it also limits DMs.
  if ((msg.chat_type === 'group' || config.chats.length) && !config.chats.includes(msg.chat_id)) return
  let body = ''
  if (msg.message_type === 'text') {
    if (viaSdk) {
      try { body = JSON.parse(msg.content)?.text } catch { return }
    } else body = msg.content
  } else body = '收到一条非文本消息，请到飞书查看'
  const text = clean(body, 6500)
  if (!text) return
  // A group event may render its leading @mention as a placeholder or as
  // the display name. Never strip arbitrary prose or infer an Agent from it.
  let instruction=text
  if (msg.chat_type==='group' && Array.isArray(msg.mentions)) {
    const keys=msg.mentions.slice(0,32).flatMap(m=>[m?.key,m?.name && '@'+m.name])
      .filter(k=>typeof k==='string'&&k.startsWith('@')&&k.length>1)
    const prefix=keys.find(k=>text.startsWith(k)&&/^\s/u.test(text.slice(k.length)))
    if(prefix) instruction=text.slice(prefix.length).trimStart()
  }
  const command = msg.message_type === 'text' && instruction.match(/^\/spm\s+([\s\S]+)$/u)
  const proposal=command?.[1]?.match(/^(?:mission|plan)\s+([\s\S]+)$/u)
  if (proposal) return {key:msg.message_id,goal:proposal[1]}
  return {
    key: msg.message_id,
    title: command ? '飞书 · 新任务待确认' : '飞书 · ' + (msg.chat_type === 'group' ? '群消息' : '私信'),
    body: redact(text),
    ...(command ? { task: parseDispatch(command[1]) } : {}),
  }
}

export function listenFeishu(store, { spawnChild = spawn, baseDelay = 2000 } = {}) {
  const config = store.config.feishu
  if (!config.enabled) {
    store.service('feishu', '已关闭')
    return () => {}
  }
  let stopped = false, retry, current, delay = baseDelay
  function connect() {
    if (stopped) return
    store.service('feishu', '连接中')
    const child = spawnChild(which('lark-cli') || 'lark-cli', ['event', 'consume', 'im.message.receive_v1', '--as', 'bot'],
      { stdio: ['pipe', 'pipe', 'pipe'], cwd: store.home, shell: false })
    current = child
    const readyTimer = setTimeout(() => child.kill(), 65000)
    let cause = '连接中断'
    let ready = false
    const early = []
    const input = createInterface({ input: child.stdout, crlfDelay: Infinity })
    const errors = createInterface({ input: child.stderr, crlfDelay: Infinity })
    function consume(msg) {
      try {
        const event = feishuMessage(JSON.parse(msg), config)
        if (event) receive(store, 'feishu', event)
      } catch { store.service('feishu', '收到异常数据，已跳过') }
    }
    errors.on('line', msg => {
      if (stopped) return
      if (msg.includes('[event] ready event_key=im.message.receive_v1')) {
        clearTimeout(readyTimer)
        store.service('feishu', '已连接')
        delay = baseDelay
        ready = true
        for (const msg of early.splice(0)) consume(msg)
      } else if (/reconnecting/i.test(msg)) store.service('feishu', '正在重连')
      else if (/dropped/i.test(msg)) store.service('feishu', '可能丢失事件，请检查飞书')
      else if (/permission|auth|scope/i.test(msg)) cause = '请检查机器人授权与订阅'
    })
    input.on('line', msg => {
      if (stopped || msg.length > 1000000) return
      if (ready) consume(msg)
      else if (early.length<100 && msg.length<=65536) early.push(msg)
      else store.service('feishu','启动期间消息过多，请检查飞书')
    })
    child.on('error', e => { cause = e.code === 'ENOENT' ? '未安装 lark-cli' : '启动失败' })
    child.stdin.on('error', () => {})
    child.once('close', () => {
      clearTimeout(readyTimer)
      input.close()
      errors.close()
      if (stopped) return
      store.service('feishu', cause + '，稍后重试')
      retry = setTimeout(connect, delay)
      delay = Math.min(delay * 2, 120000)
    })
    // lark-cli treats EOF on stdin as shutdown. Keep the pipe open until stop().
  }
  connect()
  return () => {
    stopped = true
    clearTimeout(retry)
    current?.stdin.end()
    current?.kill()
  }
}

export function sessionEvent(store, session, event) {
  if (session.header?.origin === 'subagent' || !session.id || !Number.isSafeInteger(event.seq)) return
  const data = event.data ?? {}
  let phase, title, kind = 'info'
  switch (event.type) {
    case 'turn/start': phase = 'busy'; break
    case 'approval/asked': phase = 'waiting'; title = '有一项操作需要批准'; kind = 'attention'; break
    case 'approval/decided': phase = 'busy'; break
    case 'tool/call':
      if (data.name !== 'ask_user_question') return
      phase = 'question'; title = '有问题等你回答'; kind = 'attention'
      break
    case 'tool/result':
      if (store.one('SELECT phase FROM sessions WHERE id=?', session.id)?.phase !== 'question') return
      phase = 'busy'
      break
    case 'turn/end': {
      phase = 'idle'
      const reason = data.reason?.kind
      if (reason === 'completed') { title = '会话已完成'; kind = 'success' }
      else if (reason === 'aborted') title = '会话已停止'
      else { title = '会话未完成 · ' + line(reason || '未知原因', 32); kind = 'error' }
      break
    }
    default: return
  }
  return store.tx(() => {
    const space = findSpace(store, session.header?.cwd)?.id ?? null
    const changed = store.run('INSERT INTO sessions VALUES (?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET ' +
      'seq=excluded.seq,phase=excluded.phase,space=excluded.space,touched=excluded.touched WHERE excluded.seq>sessions.seq',
      session.id, event.seq, phase, space, now())
    if (!changed.changes) return
    store.service('dsh', '已接收事件')
    if (phase === 'busy' || phase === 'idle') store.run(
      "UPDATE events SET seen=1 WHERE source='dsh' AND kind='attention' AND substr(key,1,?)=?",
      session.id.length + 1, session.id + ':')
    if (title) store.emit({ source: 'dsh', key: session.id + ':' + event.seq, kind, space,
      title: (space || 'dsh') + ' · ' + title, body: '会话 ' + session.id + '。请在原会话中查看或处理。' })
  })
}
