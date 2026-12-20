// Bump on every worker deploy. /api/health echoes it so the arena page — and
// you — can confirm which build is actually live at doom.yuccabucca.com,
// rather than guessing from the dashboard's version list.
const BUILD = 'relay-5'

export default {
  async fetch(request, env) {
    let url = new URL(request.url)
    let route = url.pathname.slice(1).split('/')[0]

    switch (route) {
      case 'api':
        return handleApiRequest(url.pathname, request, env)
      default:
        return new Response('notfound ' + route, { status: 404 })
    }
  },
}

async function checkRoom(perma, env) {
  try {
    const parts = perma.split('-')
    const digest = await crypto.subtle.digest(
      { name: 'SHA-256' },
      new TextEncoder().encode(parts[0] + env.DOOM_KEY),
    )
    const hash = Array.from(new Uint8Array(digest))
    const hex = hash
      .slice(0, 4)
      .map(b => b.toString(16).padStart(2, '0'))
      .join('')
    return parts[1] == hex ? parts[0] : false
  } catch (e) {
    return false
  }
}

async function createRoom(env) {
  const room = env.router.newUniqueId().toString()
  const digest = await crypto.subtle.digest(
    { name: 'SHA-256' },
    new TextEncoder().encode(room + env.DOOM_KEY),
  )
  const hash = Array.from(new Uint8Array(digest))
  const hex = hash
    .slice(0, 4)
    .map(b => b.toString(16).padStart(2, '0'))
    .join('')
  return `${room}-${hex}`
}

async function jsonReply(json, status) {
  return new Response(JSON.stringify(json), {
    headers: {
      'content-type': 'application/json;charset=UTF-8',
      'Access-Control-Allow-Origin': '*',
    },
    status: status,
  })
}

async function handleApiRequest(path, request, env) {
  let parts = path.slice(1).split('/')
  let room = false

  if (request.method === 'OPTIONS') {
    return new Response(null, {
      headers: {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Allow-Headers': 'content-type',
      },
    })
  }

  switch (parts[1]) {
    case 'lobby': {
      // Single global lobby Durable Object.
      const id = env.lobby.idFromName('global')
      return env.lobby.get(id).fetch(request)
    }

    case 'ws':
    case 'room':
      room = await checkRoom(parts[2], env)
      if (room) {
        // in the future this will be our game id
        let id = env.router.idFromString(room)
        let routerObject = env.router.get(id)
        // Forward the ORIGINAL request. The upstream doom-workers code
        // passed (path, request) — a relative URL string — which the
        // modern module-workers runtime rejects (Request URLs must be
        // absolute), 500-ing every game WebSocket while plain HTTPS
        // routes kept working. Forwarding `request` untouched also
        // keeps the WebSocket upgrade attached, which a copied Request
        // would not.
        return routerObject.fetch(request)
      } else {
        return jsonReply({ reason: 'invalid room' }, 404)
      }

    case 'newroom':
      room = await createRoom(env)
      return jsonReply({ room: room }, 200)

    // Is the relay alive, and which build? Cheap GET, no Durable Object.
    case 'health':
      return jsonReply({ ok: true, build: BUILD, time: Date.now() }, 200)

    // Transport probe. Isolates "the WebSocket path through Cloudflare works"
    // from "the Doom netgame handshake works" — the play page's TEST RELAY
    // button opens this and echoes a ping. If echo succeeds but a game still
    // fails, the problem is in the game layer, not the relay. If echo fails,
    // it is DNS / the route / Cloudflare WebSockets / an un-redeployed worker.
    case 'echo': {
      if (request.headers.get('Upgrade') !== 'websocket') {
        return jsonReply({ ok: true, note: 'connect with a websocket to echo-test' }, 200)
      }
      const [client, server] = Object.values(new WebSocketPair())
      server.accept()
      server.addEventListener('message', (e) => { try { server.send(e.data) } catch (x) {} })
      return new Response(null, { status: 101, webSocket: client })
    }

    default:
      return jsonReply({ reason: 'api not found' }, 404)
  }
}

export class Router {
  constructor(controller, env) {
    this.storage = controller.storage
    this.env = env
    this.sessions = []
    this.gameStarted = false
  }

  async fetch(request) {
    let url = new URL(request.url)
    let up = url.pathname.slice(1).split('/')

    switch (up[1]) {
      case 'room':
        var room = await checkRoom(up[2], this.env)
        if (room) {
          if (up[3] == 'started') {
            this.gameStarted = true
          }
          return jsonReply(
            {
              room: room,
              gameStarted: this.gameStarted,
              players: this.sessions.length,
            },
            200,
          )
        } else {
          return jsonReply({ reason: 'invalid room' }, 404)
        }

      case 'ws':
        if (request.headers.get('Upgrade') != 'websocket') {
          return new Response('expected websocket', { status: 400 })
        }

        // Get the client's IP address for use with the rate limiter.
        // let ip = request.headers.get('CF-Connecting-IP')

        const [client, server] = Object.values(new WebSocketPair())

        await this.handleSession(server)
        return new Response(null, { status: 101, webSocket: client })

      // A Durable Object that returns undefined is a runtime error (it shows
      // up as a spike in the dashboard's error count). Answer unknown paths.
      default:
        return jsonReply({ reason: 'router: unknown path' }, 404)
    }
  }

  async handleSession(webSocket) {
    webSocket.accept()

    webSocket.addEventListener('message', async msg => {
      try {
        let data = msg.data
        let from = new Uint32Array(data.slice(4, 8))[0]
        let to = new Uint32Array(data.slice(0, 4))[0]
        let i

        if (from == 1 && to == 0) {
          // initial packet from doom server, let's restart
          this.sessions.forEach(s => {
            s.ws.close(1011, 'closing')
          })
          this.sessions = []
        }

        // Bind — or REBIND — this uid to the socket the packet actually
        // arrived on. Only adding when the uid was unknown was the bug behind
        // "the game runs for a few seconds then everyone is booted": the
        // engine re-opens its socket after ANY blip (net_websockets.c clears
        // inittedWebSockets in WebSocketClose and on a failed send, then
        // reconnects on the next packet), and it keeps the SAME uid. The
        // relay went on routing that uid to the dead socket, so both peers
        // fell silent and Doom timed them out.
        const known = this.sessions.find(c => c.from === from)
        if (!known) this.sessions.push({ ws: webSocket, from: from })
        else if (known.ws !== webSocket) known.ws = webSocket

        // send this packet to the corresponding client
        const dst = this.sessions.find(c => c.from === to)
        if (dst) {
          try {
            dst.ws.send(data.slice(4))
          } catch (x) {
            // Target socket is gone. Drop it so the peer's next packet can
            // rebind a fresh one instead of us holding a corpse forever.
            this.sessions = this.sessions.filter(s => s !== dst)
          }
        }
      } catch (err) {
        // Sending the stack back down a game socket corrupts the binary
        // protocol (and throws again if the socket is already closing).
        // Swallow it — a single bad frame must not tear the relay down.
        try { console.log('relay session error: ' + (err && err.stack || err)) } catch (x) {}
      }
    })

    // On "close" and "error" events, drop this socket from the table.
    // `i` used to be assigned here without a declaration. Worker modules are
    // strict mode, so that threw ReferenceError on EVERY close: sessions were
    // never cleaned up, and each disconnect added to the dashboard's error
    // count. Only remove the entry if it still points at THIS socket — a
    // reconnect may already have rebound the uid to a newer one.
    const closeOrErrorHandler = () => {
      this.sessions = this.sessions.filter(e => e.ws !== webSocket)
    }
    webSocket.addEventListener('close', closeOrErrorHandler)
    webSocket.addEventListener('error', closeOrErrorHandler)
  }
}


// ---------------------------------------------------------------------------
// Arena lobby — a single global Durable Object holding the public level
// registry. Generated levels carry {seed, rooms, enemies} so joiners rebuild
// the WAD locally (deterministic generator). A hand-made level (relay-4)
// carries its packed description instead — see `level` below.
// Entries expire after 4 hours, or after 10 minutes with zero players.
// ---------------------------------------------------------------------------
// A packed level is at most this many base64url characters (the arena page
// uses the same number), and the lobby keeps at most this many of them.
// relay-5: 60000 -> 400000, for maps loaded from .wad files (Freedoom's
// biggest packs to about 150000). A Durable Object storage value holds at
// most 128 KiB, so a level longer than LEVEL_PART is kept in parts.
const LEVEL_MAX = 400000
const LEVEL_SLOTS = 40
const LEVEL_PART = 100000

export class Lobby {
  constructor(controller, env) {
    this.storage = controller.storage
    this.env = env
  }

  // A level is one value under blob:<room>, or { parts: n } there and the
  // text in part:<room>:0..n-1. Rooms whose level is in parts count once
  // against LEVEL_SLOTS, like any other.
  async putLevel(room, level) {
    await this.dropLevel(room)
    if (level.length <= LEVEL_PART) { await this.storage.put('blob:' + room, level); return }
    const n = Math.ceil(level.length / LEVEL_PART)
    for (let i = 0; i < n; i++) await this.storage.put('part:' + room + ':' + i, level.slice(i * LEVEL_PART, (i + 1) * LEVEL_PART))
    await this.storage.put('blob:' + room, { parts: n })
  }
  async getLevel(room) {
    const b = await this.storage.get('blob:' + room)
    if (typeof b === 'string') return b
    if (!b || !(b.parts > 0) || b.parts > Math.ceil(LEVEL_MAX / LEVEL_PART)) return null
    let out = ''
    for (let i = 0; i < b.parts; i++) {
      const p = await this.storage.get('part:' + room + ':' + i)
      if (typeof p !== 'string') return null
      out += p
    }
    return out
  }
  async dropLevel(room) {
    const b = await this.storage.get('blob:' + room)
    if (b && typeof b === 'object' && b.parts > 0) {
      for (let i = 0; i < Math.min(b.parts, Math.ceil(LEVEL_MAX / LEVEL_PART)); i++) await this.storage.delete('part:' + room + ':' + i)
    }
    await this.storage.delete('blob:' + room)
  }

  async fetch(request) {
    const url = new URL(request.url)
    const parts = url.pathname.slice(1).split('/')
    const action = parts[2]

    if (action === 'register' && request.method === 'POST') {
      // nothing this endpoint accepts is bigger than a packed level
      if (+(request.headers.get('content-length') || 0) > LEVEL_MAX + 4096) {
        return jsonReply({ reason: 'too large' }, 413)
      }
      let body
      try {
        body = await request.json()
      } catch (e) {
        return jsonReply({ reason: 'bad json' }, 400)
      }
      if (!body.room || typeof body.seed !== 'number') {
        return jsonReply({ reason: 'room and seed required' }, 400)
      }
      const entry = {
        room: String(body.room).slice(0, 80),
        // Defence in depth: the arena page renders names as text nodes, but
        // anyone can POST here from any origin, so don't STORE anything that
        // could hurt a future/third-party client that is less careful.
        // Arena names are a display label — letters, digits and basic
        // punctuation are all they ever need.
        name: (String(body.name || 'UNNAMED')
          .replace(/[^A-Za-z0-9 _.\-!?']/g, '')
          .trim()
          .slice(0, 24)) || 'UNNAMED',
        seed: body.seed | 0,
        rooms: Math.max(1, Math.min(100, body.rooms | 0)),
        enemies: Math.max(0, Math.min(100, body.enemies | 0)),
        maxPlayers: Math.max(1, Math.min(4, body.maxPlayers | 0)),
        dm: !!body.dm,
        created: Date.now(),
      }
      // relay-4: a hand-made level. The host sends its packed description
      // (deflate + base64url of a sanitized JSON spec); joiners fetch it from
      // /api/lobby/level/<room> and rebuild the WAD themselves. It is opaque
      // here and never interpreted — only bounded: base64url alphabet, at most
      // LEVEL_MAX characters, stored under its own key so the lobby list
      // stays small, and deleted with the entry. Clients treat it as
      // untrusted (size-capped inflate, whitelist rebuild).
      let level = null
      if (body.level != null) {
        if (typeof body.level !== 'string' || body.level.length > LEVEL_MAX ||
            !/^[A-Za-z0-9_-]+$/.test(body.level)) {
          return jsonReply({ reason: 'bad level' }, 400)
        }
        const n = (await this.storage.list({ prefix: 'blob:' })).size
        if (n >= LEVEL_SLOTS && !(await this.storage.get('blob:' + entry.room))) {
          return jsonReply({ reason: 'too many custom levels right now' }, 503)
        }
        level = body.level
        entry.custom = true
        // relay-5: a map loaded from a .wad file rather than a description
        // of rooms. Only the kind and the map's name are kept: [A-Z0-9_].
        if (body.kind === 'wad') {
          entry.kind = 'wad'
          entry.label = String(body.label || '').toUpperCase().replace(/[^A-Z0-9_]/g, '').slice(0, 8) || 'MAP'
        }
      }
      await this.storage.put('lvl:' + entry.room, entry)
      if (level) await this.putLevel(entry.room, level)
      else await this.dropLevel(entry.room)
      return jsonReply({ ok: true }, 200)
    }

    if (action === 'level' && request.method === 'GET') {
      const room = String(parts[3] || '').slice(0, 80)
      const entry = room && await this.storage.get('lvl:' + room)
      const level = entry && entry.custom && await this.getLevel(room)
      if (!level) return jsonReply({ reason: 'no such level' }, 404)
      return jsonReply({ level }, 200)
    }

    if (action === 'list') {
      const all = await this.storage.list({ prefix: 'lvl:' })
      const now = Date.now()
      const levels = []
      for (const [key, entry] of all) {
        if (now - entry.created > 4 * 3600 * 1000) {
          await this.storage.delete(key)
          await this.dropLevel(entry.room)
          continue
        }
        // Live player count from the room's Router DO.
        let players = 0
        try {
          const id = this.env.router.idFromString(entry.room.split('-')[0])
          const res = await this.env.router.get(id).fetch('https://internal/api/room/' + entry.room)
          if (res.ok) players = ((await res.json()).players | 0)
        } catch (e) { /* room gone */ }
        if (players === 0 && now - entry.created > 10 * 60 * 1000) {
          await this.storage.delete(key)
          await this.dropLevel(entry.room)
          continue
        }
        levels.push({ ...entry, players })
        if (levels.length >= 25) break
      }
      levels.sort((a, b) => b.created - a.created)
      return jsonReply({ levels }, 200)
    }

    return jsonReply({ reason: 'lobby api not found' }, 404)
  }
}
