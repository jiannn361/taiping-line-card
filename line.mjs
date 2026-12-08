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

    const replies = await Promise.all(matches.map(event =>
      fetch('https://api.line.me/v2/bot/message/reply', {
        method: 'POST',
        headers: {
          authorization: 'Bearer ' + LINE_CHANNEL_ACCESS_TOKEN,
          'content-type': 'application/json'
        },
        body: JSON.stringify({ replyToken: event.replyToken, messages: [card] }),
        signal: AbortSignal.timeout(5000)
      })
    )).catch(() => null)

    return new Response(null, { status: replies?.every(reply => reply.ok) ? 200 : 502 })
  }
}
