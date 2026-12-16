const { facilities, distance, districts } = require('./parking.js')
const { publicQuery } = require('./public-query.cjs')
const ts = require('./ts-parking.cjs')

const zones = ['광장(전통)시장', '종로·청계 관광특구', '동대문 관광특구']

function count(value) {
  if (typeof value === 'string' && /^\d+$/.test(value)) value = Number(value)
  return Number.isSafeInteger(value) && value >= 0 ? value : null
}

function normalize(row) {
  if (!row || String(row.PRK_STTS_YN) !== '1') return { spaces: null, updated: null }
  const stamp = row.NOW_PRK_VHCL_UPDT_TM
  let updated = null
  if (typeof stamp === 'string' && /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(stamp)) {
    const local = stamp.replace(' ', 'T')
    const ms = Date.parse(local + '+09:00')
    if (Number.isFinite(ms) && new Date(ms + 32400000).toISOString().startsWith(local)) updated = ms
  }
  const total = count(row.TPKCT), used = count(row.NOW_PRK_VHCL_CNT)
  const spaces = total > 0 && used !== null && used <= total ? total - used : null
  return { spaces, updated }
}

async function json(get, url, headers) {
  const res = await get(url, { headers, redirect: 'error', signal: AbortSignal.timeout(8000) })
  if (!res.ok) throw Error('조회 실패')
  return res.json()
}

async function pages(load) {
  const rows = []
  let total
  for (let n=1; ; n++) {
    const {items,size,page} = await load(n)
    const expected = count(size ?? (n===1 ? items?.length : null))
    if (!Array.isArray(items) || expected === null || expected > 100000 ||
        (page != null && Number(page)!==n) || (n>1 && total!==expected) ||
        items.length !== Math.min(1000,expected-rows.length)) throw Error('불완전한 응답')
    total = expected
    rows.push(...items)
    if (rows.length===total) return rows
  }
}

function seoul(get, key, api, area='') {
  return pages(async n=>{
    const url = 'http://openapi.seoul.go.kr:8088/' + encodeURIComponent(key) +
      '/json/' + api + '/' + ((n-1)*1000+1) + '/' + (api==='citydata'?5:n*1000) + '/' + encodeURIComponent(area)
    const data = await json(get, url)
    if (api === 'citydata') return {items:data.CITYDATA?.PRK_STTS}
    const result = data[api]
    if (result?.RESULT?.CODE !== 'INFO-000') throw Error('응답 오류')
    return {items:result.row,size:result.list_total_count}
  })
}

function standard(get, key, district) {
  return pages(async pageNo=>{
    const query = publicQuery(key, {pageNo,numOfRows:1000,type:'json',
      instt_code:(300+districts.indexOf(district))*10000})
    const data = await json(get, 'https://api.data.go.kr/openapi/tn_pubr_prkplce_info_api?' + query)
    if ((data.response?.header ?? data.header)?.resultCode==='03') return {items:[],size:0}
    const body = data.response?.body ?? data.body
    const items = body?.items?.item ?? body?.items
    return {items:count(body?.totalCount)===0 ? [] : items,size:body?.totalCount,page:body?.pageNo}
  })
}

function districtOf(address) {
  const local = String(address).trim().replace(/^서울(특별시)?\s*/,'')
  return districts.find(d=>local.startsWith(d))
}

async function kakao(get, key) {
  const query = new URLSearchParams({category_group_code:'PK6', x:126.9996, y:37.57003,
    radius:1000, sort:'distance', size:15})
  const data = await json(get, 'https://dapi.kakao.com/v2/local/search/category.json?' + query,
    { Authorization:'KakaoAK ' + key })
  if (!Array.isArray(data.documents)) throw Error('응답 오류')
  return data.documents
}

function facility(api, r, area) {
  let code, name, lat, lon, address
  if (api === 'GetParkInfo') {
    ;({PKLT_CD:code, PKLT_NM:name, LAT:lat, LOT:lon, ADDR:address} = r)
  } else if (api === 'citydata') {
    ;({PRK_CD:code, PRK_NM:name, LAT:lat, LNG:lon} = r)
    address = r.ADDRESS || r.ROAD_ADDR
  } else if (api === 'standard') {
    code = 'std-' + (r.prkplceNo || r.prkplce_no || '')
    name = r.prkplceNm || r.prkplce_nm
    lat = r.latitude
    lon = r.longitude
    address = r.lnmadr || r.rdnmadr
  } else {
    code = 'kakao-' + (r.id || '')
    ;({place_name:name, y:lat, x:lon, address_name:address} = r)
  }
  const district = districts.includes(area) ? area :
    districtOf(address)
  if (!district || !code || !/^(?:std-|kakao-)?\d[\d-]*$/.test(code) ||
      typeof name !== 'string' || !name.trim() || !(lat > 37.4 && lat < 37.8 && lon > 126.7 && lon < 127.3)) return
  return {code:String(code), address:String(address||''), name:name.trim(), point:[Number(lat), Number(lon)], district}
}

function identity(name) {
  return name.replace(/\s|공영|민영|주차장|\([시구]\)/g,'')
}

function merge(results) {
  const lots = new Map(), aliases = new Map(), rows = {}, sources = []
  function add(lot) {
    const alias = lot.district+'|'+lot.code
    const same = aliases.get(alias) || [...lots.values()].find(other =>
      other.district === lot.district && identity(other.name) === identity(lot.name) &&
      identity(lot.name) && distance(other.point, lot.point) <= (lot.name.endsWith('(시)') ? 400 : 60))
    const target = same || { ...lot, id:lot.id || 'lot-'+lot.code }
    if (lots.has(target.id) && !same) target.id += '-'+lot.district
    if (!target.address && lot.address) target.address=lot.address
    aliases.set(alias, target)
    lots.set(target.id, target)
    return target
  }
  facilities.forEach(add)
  for (const {api, area, data} of results) {
    const stats = {api, area, ok:!!data, received:data?.length ?? 0, added:0, linked:0}
    if (data?.missing) stats.missing=data.missing
    sources.push(stats)
    if (['GetParkingInfo',ts.status,ts.live].includes(api)) continue
    const candidates = (data || []).filter(Boolean).map(row => facility(api,row,area)).filter(Boolean)
    // 노상 주차장은 구획별 행 순서가 바뀌므로 같은 코드에서 항상 같은 실제 좌표를 선택한다.
    stats.invalid = stats.received-candidates.length
    candidates.sort((a,b) => a.code.localeCompare(b.code) || a.point[0]-b.point[0] || a.point[1]-b.point[1])
    for (const lot of candidates) {
      const before = lots.size
      add(lot)
      stats.added += lots.size - before
      stats.merged = candidates.length-stats.added
    }
  }
  for (const [i, {api, area, data}] of results.entries()) {
    if (api !== 'GetParkingInfo') continue
    const byLot = new Map()
    for (const row of data || []) {
      const lot = aliases.get(area+'|'+row?.PKLT_CD)
      if (!lot) continue
      const prior = byLot.get(lot)
      if (!byLot.has(lot)) byLot.set(lot,row)
      else if (prior && JSON.stringify(normalize(prior))!==JSON.stringify(normalize(row))) byLot.set(lot,null)
    }
    for (const lot of lots.values()) {
      if (lot.district !== area) continue
      if (!data) { rows[lot.id] = {failed:true}; continue }
      const row = byLot.get(lot)
      if (!row) {
        if (facilities.some(f => f.id === lot.id)) rows[lot.id] = normalize(null)
        continue
      }
      if (String(row.PRK_STTS_YN) === '1') {
        sources[i].linked++
        lot.seoulLinked = true
        rows[lot.id] = normalize(row)
      }
      if (lot.fee == null && Number(row.BSC_PRK_HR) === 5 && Number(row.ADD_PRK_HR) === 5 &&
          count(row.BSC_PRK_CRG) > 0 && row.BSC_PRK_CRG === row.ADD_PRK_CRG)
        lot.fee = 12 * Number(row.BSC_PRK_CRG)
    }
  }
  for (const area of districts) ts.linkTS(area,results,sources,lots,rows,identity)
  for (const lot of lots.values()) {
    if (/버스|화물|전용|거주자우선/.test(lot.name)) lot.restricted = true
  }
  return {lots:[...lots.values()], rows, sources}
}

async function readParking(key, get = fetch, options = {}) {
  const jobs = [], results = []
  function job(api,area,load,cache=options.staticCache) {
    const slot = {api,area}
    results.push(slot)
    jobs.push(async()=>{
      try { slot.data = await (cache ? cache(api+'|'+area,load) : load()) }
      catch { /* 한 출처의 장애는 해당 항목에만 표시한다. */ }
    })
  }
  if (key) {
    for (const api of ['GetParkingInfo','GetParkInfo']) {
      // 서울 전체를 한 번 읽고 주소로 분리한다. 일괄 조회 실패 시 구별 복구.
      const load = ()=>seoul(get,key,api)
      const cache = api==='GetParkInfo' ? options.staticCache : options.liveCache
      try {
        const data = await (cache ? cache(api,load) : load())
        const groups = Map.groupBy(data,row=>districtOf(row?.ADDR))
        if (!groups.size || groups.has(undefined)) throw Error()
        for (const area of districts) results.push({api,area,data:groups.get(area)||[]})
      } catch {
        for (const area of districts) job(api,area,()=>seoul(get,key,api,area),cache||null)
      }
    }
    for (const area of zones) job('citydata',area,()=>seoul(get,key,'citydata',area))
  }
  if (options.standardKey) for (const area of districts)
    job('standard',area,()=>standard(get,options.standardKey,area))
  if (options.kakaoKey) job('kakao','광장시장',()=>kakao(get,options.kakaoKey))
  if (options.tsKey) {
    job(ts.live,'서울',()=>ts.loadTS(get,options.tsKey,ts.live,'서울'),options.tsLiveCache||null)
    for (const area of districts)
      job(ts.status,area,()=>ts.loadTS(get,options.tsKey,ts.status,area),options.tsCache||null)
  }
  async function worker() {
    while (jobs.length) await jobs.shift()()
  }
  await Promise.all(Array.from({length:10},worker))
  if (options.tsKey) {
    const live = results.find(r=>r.api===ts.live)
    const unmatched = new Set(live.data?.map(row=>row?.prk_center_id))
    for (const area of districts) {
      const records = results.find(r=>r.api===ts.status && r.area===area).data
      const ids = new Set(records?.map(row=>row?.prk_center_id))
      const data = records && live.data?.filter(row=>ids.has(row?.prk_center_id))
      for (const row of data||[]) unmatched.delete(row.prk_center_id)
      results.push({api:ts.live,area,data})
    }
    live.data = live.data?.filter(row=>unmatched.has(row?.prk_center_id))
    live.area='서울 미분류'
  }
  if (!results.some(r => r.data)) throw Error('조회 실패')
  return merge(results)
}

module.exports = { readParking, normalize, merge }
