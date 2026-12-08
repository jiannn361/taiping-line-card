import { createHmac, timingSafeEqual } from 'node:crypto'

const timetableUrl = 'https://www.taiping36bridge.com/pages/transportation'
const card = {
  type: 'flex',
  altText: '太平雲梯站｜公車查詢測試',
  contents: {
    type: 'bubble',
    body: {
      type: 'box', layout: 'vertical', spacing: 'md',
      contents: [
        { type: 'text', text: '太平雲梯站', weight: 'bold', size: 'xl', color: '#165B64' },
        { type: 'text', text: '公車查詢測試', weight: 'bold' },
        { type: 'text', text: '已收到測試訊息。即時到站資料尚未接入，你可以先查看官網班次。', wrap: true, size: 'sm', color: '#526066' }
      ]
    },
    footer: {
      type: 'box', layout: 'vertical',
      contents: [{
        type: 'button', style: 'primary', color: '#165B64',
        action: { type: 'uri', label: '完整時刻表', uri: timetableUrl }
      }]
    }
  }
}


const tdxBase = 'https://tdx.transportdata.tw'
const routes = {
  '107': ['太平雲梯', '梅山'],
  '113': ['太平雲梯', '大林轉運站'],
  '7315': ['瑞峰', '嘉義方向'],
  '7315A': ['瑞峰', '嘉義方向']
}
const meishanRoutes = ['7304', '7304A', '7304B', '7304C', '7323', '7323A', '7323B', '7323C']
const meishanStops = ['梅山', '梅山站', '梅山公車站']
let tokenPromise
let tokenExpires = 0

function getTdxToken() {
  if (tokenPromise && Date.now() < tokenExpires) return tokenPromise
  tokenExpires = Infinity
  tokenPromise = (async () => {
    const { TDX_CLIENT_ID, TDX_CLIENT_SECRET } = process.env
    if (!TDX_CLIENT_ID || !TDX_CLIENT_SECRET) throw new Error('TDX credentials missing')
    const response = await fetch(tdxBase + '/auth/realms/TDXConnect/protocol/openid-connect/token', {
      method: 'POST',
      body: new URLSearchParams({
        grant_type: 'client_credentials',
        client_id: TDX_CLIENT_ID,
        client_secret: TDX_CLIENT_SECRET
      }),
      signal: AbortSignal.timeout(3000)
    })
    if (!response.ok) throw new Error('TDX token HTTP ' + response.status)
    const { access_token, expires_in } = await response.json()
    if (!access_token) throw new Error('TDX token missing')
    tokenExpires = Date.now() + Math.max(0, (Number(expires_in) || 0) - 30) * 1000
    return access_token
  })().catch(error => {
    tokenPromise = undefined
    throw error
  })
  return tokenPromise
}

async function fetchStops(scope, token) {
  const endpoint = new URL(tdxBase + '/api/basic/v2/Bus/EstimatedTimeOfArrival/' + scope)
  const filters = ["contains(StopName/Zh_tw,'太平雲梯')"]
  if (scope === 'InterCity') {
    filters.push(...meishanStops.map(stop => "(Direction eq 1 and StopName/Zh_tw eq '" + stop + "')"))
  }
  endpoint.searchParams.set('$filter', filters.join(' or '))
  endpoint.searchParams.set('$format', 'JSON')
  const response = await fetch(endpoint, {
    headers: { authorization: 'Bearer ' + token },
    signal: AbortSignal.timeout(3500)
  })
  if (!response.ok) throw new Error('TDX ' + scope + ' HTTP ' + response.status)
  const rows = await response.json()
  if (!Array.isArray(rows)) throw new Error('Unexpected TDX response')
  return rows
}

function formatArrival(row) {
  if (row.StopStatus === 1) return '尚未發車'
  if ((row.StopStatus == null || row.StopStatus === 0) &&
      Number.isFinite(row.EstimateTime) && row.EstimateTime >= 0) {
    return row.EstimateTime < 60 ? '即將到站' : '約 ' + Math.ceil(row.EstimateTime / 60) + ' 分鐘'
  }
  return null
}

function cardText(text, extra = {}) {
  return { type: 'text', text, wrap: true, ...extra }
}

function addDirection(contents, title, entries) {
  contents.push({ type: 'separator', margin: 'lg' })
  contents.push(cardText(title, { weight: 'bold', color: '#165B64' }))
  if (!entries.length) {
    contents.push(cardText('目前無可顯示班次', { size: 'sm', color: '#526066' }))
  }
  for (const entry of entries) contents.push(cardText(entry, { size: 'sm' }))
}

async function buildLiveCard() {
  const contents = [
    cardText('太平雲梯｜公車到站', { weight: 'bold', size: 'xl', color: '#165B64' })
  ]
  try {
    const token = await getTdxToken()
    const results = await Promise.allSettled([
      fetchStops('InterCity', token),
      fetchStops('City/ChiayiCounty', token)
    ])
    const latest = new Map()
    const meishan = new Map()
    for (const result of results) {
      if (result.status === 'rejected') {
        console.warn(result.reason.message)
        continue
      }
      for (const row of result.value) {
        const route = [row.SubRouteName?.Zh_tw, row.SubRouteID, row.SubRouteUID,
          row.RouteName?.Zh_tw, row.RouteID]
          .map(name => String(name ?? '').trim().toUpperCase().replace(/^THB/, ''))
          .find(name => Object.hasOwn(routes, name) || meishanRoutes.includes(name))
        const direction = row.Direction
        const stop = row.StopName?.Zh_tw?.trim()
        const updated = Date.parse(row.SrcUpdateTime ?? row.UpdateTime) || 0
        if (meishanRoutes.includes(route) && direction === 1 && meishanStops.includes(stop)) {
          if (!meishan.has(route) || updated > meishan.get(route).updated) {
            meishan.set(route, { row, updated })
          }
        }
        if (!Object.hasOwn(routes, route) || ![0, 1].includes(direction) ||
            !['太平雲梯', '太平雲梯站'].includes(stop)) continue
        const key = route + ':' + direction
        if (!latest.has(key) || updated > latest.get(key).updated) {
          latest.set(key, { route, direction, updated, row })
        }
      }
    }
    const uphill = []
    const downhill = []
    for (const { route, direction, row } of [...latest.values()].sort(
      (left, right) => Object.keys(routes).indexOf(left.route) - Object.keys(routes).indexOf(right.route)
        || left.direction - right.direction
    )) {
      const arrival = formatArrival(row)
      if (!arrival) continue
      const entries = direction === 0 ? uphill : downhill
      entries.push(route + ' 往' + routes[route][direction] + '｜' + arrival)
    }
    addDirection(contents, '上山｜太平雲梯站', uphill)
    addDirection(contents, '下山｜太平雲梯站', downhill)
    const transfers = []
    for (const route of meishanRoutes) {
      const record = meishan.get(route)
      const arrival = record && formatArrival(record.row)
      if (arrival) transfers.push(route + '｜' + arrival)
    }
    if (transfers.length) {
      contents.push(cardText('下山轉乘｜梅山 → 嘉義', { weight: 'bold', margin: 'md' }))
      for (const transfer of transfers) contents.push(cardText(transfer, { size: 'sm' }))
    }
    if (results.some(result => result.status === 'rejected') && latest.size) {
      contents.push(cardText('部分路線資料暫時無法取得。', { size: 'xs', color: '#526066' }))
    }
  } catch (error) {
    console.warn(error.message)
    contents.push(cardText('即時資料暫時無法取得，請參考官網時刻表。', { size: 'sm' }))
  }
  const now = new Intl.DateTimeFormat('zh-TW', {
    timeZone: 'Asia/Taipei', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
  }).format(new Date())
  contents.push(cardText('查詢時間 ' + now + '｜資料來源 TDX', { size: 'xs', color: '#526066' }))
  const liveCard = structuredClone(card)
  liveCard.altText = '太平雲梯站｜公車即時到站'
  liveCard.contents.body.contents = contents
  liveCard.contents.footer.contents.unshift({
    type: 'button', style: 'secondary',
    action: { type: 'message', label: '重新查詢', text: '測試公車' }
  })
  return liveCard
}

export default {
  async fetch(request) {
    if (request.method !== 'POST') return new Response(null, { status: 405 })

    const { LINE_CHANNEL_SECRET, LINE_CHANNEL_ACCESS_TOKEN } = process.env
    if (!LINE_CHANNEL_SECRET || !LINE_CHANNEL_ACCESS_TOKEN) {
      return new Response(null, { status: 503 })
    }

    const body = Buffer.from(await request.arrayBuffer())
    const expected = createHmac('sha256', LINE_CHANNEL_SECRET).update(body).digest()
    const signature = Buffer.from(request.headers.get('x-line-signature') ?? '', 'base64')
    if (signature.length !== expected.length || !timingSafeEqual(signature, expected)) {
      return new Response(null, { status: 401 })
    }

    const { events } = JSON.parse(body.toString('utf8'))
    const matches = events.filter(event =>
      event.type === 'message' && event.message.type === 'text' &&
      event.message.text.trim() === '測試公車' && event.replyToken &&
      !event.deliveryContext?.isRedelivery
    )

    if (!matches.length) return new Response(null, { status: 200 })
    const liveCard = await buildLiveCard()

    const replies = await Promise.all(matches.map(event =>
      fetch('https://api.line.me/v2/bot/message/reply', {
        method: 'POST',
        headers: {
          authorization: 'Bearer ' + LINE_CHANNEL_ACCESS_TOKEN,
          'content-type': 'application/json'
        },
        body: JSON.stringify({ replyToken: event.replyToken, messages: [liveCard] }),
        signal: AbortSignal.timeout(5000)
      })
    )).catch(() => null)

    return new Response(null, { status: replies?.every(reply => reply.ok) ? 200 : 502 })
  }
}

