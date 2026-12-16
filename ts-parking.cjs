const { publicQuery } = require('./public-query.cjs')
const { distance, districts, sigungu } = require('./parking.js')

const status = 'PrkSttusInfo'
const live = 'PrkRealtimeInfo'

async function loadTS(get, key, api, area) {
  const sigunguCd = sigungu[districts.indexOf(area)]
  if (!sigunguCd && !(area==='서울' && api===live)) throw Error('자치구 오류')
  async function page(pageNo, expected) {
    const query = publicQuery(key, {pageNo, numOfRows:1000, format:2, sidoCd:11,
      ...sigunguCd && {sigunguCd}})
    const response = await get('https://apis.data.go.kr/B553881/Parking_v1/'+api+'_v1?'+query,
      {redirect:'error',signal:AbortSignal.timeout(15000)})
    if (!response.ok) throw Error('공단 조회 실패')
    const data = await response.json()
    const body = data.response?.body ?? data.body ?? data
    const total = integer(body.totalCount), items = body[api] ?? (total === 0 ? [] : null)
    if (integer(body.resultCode) !== 0 || integer(body.pageNo) !== pageNo ||
        total === null || total > 50000 || (expected !== undefined && total !== expected) ||
        !Array.isArray(items) || items.length !== Math.min(1000,total-1000*(pageNo-1)) &&
        !(api===status && pageNo===Math.ceil(total/1000) && items.length>0 && items.length<total-1000*(pageNo-1)))
      throw Error('공단 응답 불완전')
    return {total, items}
  }
  const {total,items} = await page(1)
  for (let n=2; n<=Math.ceil(total/1000); n++)
    items.push(...(await page(n,total)).items)
  if (items.length<total) items.missing=total-items.length
  return items
}

// 기본 보관 시간은 한 시간이다. 동시 요청은 진행 중인 Promise를 공유한다. 실패한 요청은 다음 조회에서 재시도한다.
function facilityCache(ttl=3600000) {
  const cache = new Map()
  return (area, load) => {
    const hit = cache.get(area)
    if (hit && hit.until > Date.now()) return hit.promise
    const entry = {until:Infinity, promise:load()}
    entry.promise.then(()=>{entry.until=Date.now()+ttl},()=>{entry.until=0})
    cache.set(area,entry)
    return entry.promise
  }
}

function integer(value) {
  if (typeof value === 'string' && /^\d+$/.test(value)) value = Number(value)
  return Number.isSafeInteger(value) && value >= 0 ? value : null
}

function uniqueRows(data, fields) {
  const index = new Map()
  for (const row of data || []) {
    const id = row?.prk_center_id
    if (typeof id !== 'string' || !/^\d+(?:-\d+)+$/.test(id)) continue
    const prev = index.get(id)
    if (!index.has(id)) index.set(id,row)
    else if (prev && fields.some(k=>row[k] !== prev[k])) index.set(id,null)
  }
  return index
}

function linkTS(area, results, sources, lots, rows, identity) {
  const find = api => results.findIndex(r=>r.api === api && r.area === area)
  const s = find(status), r = find(live)
  if (s < 0 || !results[s].data) return
  Object.assign(sources[s],{merged:0,ambiguous:0})
  const records = uniqueRows(results[s].data,['prk_plce_nm','prk_plce_adres_sigungu',
    'prk_plce_adres_sido','prk_plce_entrc_la','prk_plce_entrc_lo'])
  const readings = uniqueRows(results[r]?.data,['pkfc_Available_ParkingLots_total','pkfc_ParkingLots_total'])
  const existing = new Map()
  function index(lot,key) {
    if (!existing.has(key)) existing.set(key,[])
    existing.get(key).push(lot)
  }
  for (const lot of lots.values()) if (lot.district === area) index(lot,identity(lot.name))
  sources[s].duplicates = results[s].data.length - records.size
  if (r >= 0) sources[r].duplicates = (results[r].data?.length || 0) - readings.size
  const candidates = []
  const matches = new Map()
  for (const [id,f] of records) {
    if (!f || f.prk_plce_adres_sigungu !== area || f.prk_plce_adres_sido !== '서울특별시' ||
        typeof f.prk_plce_nm !== 'string') continue
    const address = String(f.prk_plce_adres || '').trim()
    const name = f.prk_plce_nm.trim() || (readings.has(id) && address ? address+' 주차장' : '')
    const key = identity(name)
    const point = [Number(f.prk_plce_entrc_la),Number(f.prk_plce_entrc_lo)]
    if (!key || !(point[0]>37.4 && point[0]<37.8 && point[1]>126.7 && point[1]<127.3)) continue
    const near = (existing.get(key)||[]).filter(l=>distance(l.point,point)<=250)
    if (near.length > 1) { sources[s].ambiguous++; continue }
    const target = near[0]
    if (target) matches.set(target,(matches.get(target)||0)+1)
    candidates.push({id,name,point,target,key,address})
  }
  // 동일 시설로 판단한 여러 공단 ID 중 실시간 연결이 있는 ID를 우선한다.
  candidates.sort((a,b)=>Number(readings.has(b.id))-Number(readings.has(a.id)))
  for (const {id,name,point,target,key,address} of candidates) {
    if (target && matches.get(target) !== 1 && !readings.has(id)) { sources[s].ambiguous++; continue }
    if ((!target && existing.get(key)?.some(l=>distance(l.point,point)<=60)) || target?.tsLinked) {
      sources[s].merged++
      continue
    }
    const lot = target || {id:'ts-'+area+'-'+id,code:'ts-'+id,district:area,name,point,address}
    if (target) sources[s].linked++
    else {
      lots.set(lot.id,lot)
      index(lot,key)
      sources[s].added++
    }
    if (!lot.address && address) lot.address = address
    if (!results[r]?.data) { lot.ts = '실시간 조회 실패'; continue }
    if (!readings.has(id)) continue
    const reading = readings.get(id)
    const total = integer(reading?.pkfc_ParkingLots_total)
    const free = integer(reading?.pkfc_Available_ParkingLots_total)
    // 공단 실시간 응답에는 원천 갱신 시각이 없다. 조회 시각으로 대체하지 않는다.
    lot.ts = !reading ? '중복 수치 충돌' : !(total > 0 && free !== null && free <= total)
      ? '잔여면 수치 오류' : '갱신 시각 미제공'
    lot.tsLinked = true
    sources[r].linked++
    if (!rows[lot.id]) rows[lot.id] = {tsReason:lot.ts}
  }
}

module.exports = {status,live,loadTS,facilityCache,linkTS}
