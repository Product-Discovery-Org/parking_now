const { facilityCache } = require('./ts-parking.cjs')
const { gzipSync } = require('node:zlib')
const { createServer } = require('node:https')
const { readFileSync } = require('node:fs')
const { normalize, readParking } = require('./feeds.cjs')

const files = new Map([
  ['/', 'index.html'], ['/index.html','index.html'], ['/style.css','style.css'],
  ['/parking.js','parking.js'], ['/live.js','live.js'], ['/app.js','app.js']
])

const { locationRequest } = require('./location.cjs')
function handler(read, searchKey, get) {
  return async (req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Content-Security-Policy', "default-src 'self'; frame-ancestors 'none'; base-uri 'none'")
    if (req.method === 'POST' && req.url === '/api/location') return locationRequest(req,res,searchKey,get)
    if (req.method !== 'GET') return res.writeHead(405).end()
    if (req.url === '/api/parking') {
      res.setHeader('Content-Type', 'application/json')
      try {
        const data = await read()
        if (req.headers?.['accept-encoding']?.includes('gzip')) {
          res.setHeader('Content-Encoding','gzip')
          res.end(data.gzip || gzipSync(JSON.stringify(data)))
        } else res.end(data.json || JSON.stringify(data))
      }
      catch { res.writeHead(502).end('{"error":"unavailable"}') }
      return
    }
    const file = files.get(req.url)
    if (!file) return res.writeHead(404).end()
    const type = file.endsWith('.js') ? 'javascript' : file.split('.').pop()
    res.setHeader('Content-Type', 'text/' + type + '; charset=utf-8')
    try { res.end(readFileSync(__dirname + '/' + file)) }
    catch { res.writeHead(500).end() }
  }
}

function tlsOptions() {
  if (process.env.TLS_KEY || process.env.TLS_CERT)
    return { key: readFileSync(process.env.TLS_KEY), cert: readFileSync(process.env.TLS_CERT) }
  const pem = readFileSync(__dirname + '/.local.pem')
  return { key: pem, cert: pem }
}

function reader(key,options,get=fetch,waitUntil) {
  const cached = facilityCache(30000)
  const config = {...options,tsCache:facilityCache(3900000),staticCache:facilityCache(3900000),
    liveCache:facilityCache(30000),tsLiveCache:facilityCache(300000)}
  function encode(data) {
    const json = JSON.stringify(data)
    return {json,gzip:gzipSync(json,{level:2})}
  }
  // 공단 대량 수집 중에도 서울시의 최신 수치를 먼저 제공한다.
  let nextWarmup = options.tsKey && key ? 0 : Infinity
  let warming
  return async()=>{
    if (Date.now()>=nextWarmup) {
      if (!warming) {
        config.tsCache = facilityCache(3900000)
        config.staticCache = facilityCache(3900000)
        warming = readParking(key,get,config).then(data=>{
          nextWarmup = Date.now()+3600000
          return encode(data)
        }).finally(()=>{warming=null})
        warming.catch(()=>{})
      }
      const full = warming
      waitUntil?.(full.catch(()=>{}))
      const early = await cached('early',async()=>encode({
        ...await readParking(key,get,{...config,tsKey:null,standardKey:null}),pending:true
      })).catch(()=>null)
      if (early && Date.now()>=nextWarmup) return early
      return cached('city',()=>full)
    }
    return cached('city',async()=>encode(await readParking(key,get,config)))
  }
}

if (require.main === module) {
  try {
    const tls = tlsOptions()
    process.loadEnvFile(__dirname + '/.env')
    const key = process.env.SEOUL_OPEN_API_KEY
    const options = {tsKey:process.env.TS_PARKING_KEY,
      standardKey:process.env.PARKING_STANDARD_KEY, kakaoKey:process.env.KAKAO_LOCAL_KEY}
    if (!key && !options.tsKey && !options.standardKey && !options.kakaoKey) throw Error()
    const port = Number(process.env.PORT || 8181)
    createServer(tls, handler(reader(key, options), process.env.KAKAO_SEARCH_KEY || options.kakaoKey))
      .on('error', () => { console.error('HTTPS 포트를 확인하세요.'); process.exitCode = 1 })
      .listen(port, '127.0.0.1', () => console.log('https://127.0.0.1:' + port))
  } catch { console.error('인증키와 TLS 인증서 또는 OpenSSL 설정을 확인하세요.'); process.exitCode = 1 }
}
module.exports = { reader, normalize, readParking, handler, tlsOptions }
