const { publicQuery } = require('./public-query.cjs')

// 승인 후 실제 하위 필드명과 제공 범위만 확인한다. 원문·요청 URL은 출력하지 않는다.
async function inspect(key, get = fetch) {
  if (!key) throw Error('TS_PARKING_KEY 필요')
  const report = []
  for (const sigunguCd of ['11110','11140']) {
    for (const type of ['PrkSttusInfo','PrkRealtimeInfo']) {
      const query = publicQuery(key, {pageNo:1, numOfRows:10, format:2, sidoCd:11, sigunguCd})
      const entry = {sigunguCd, type, ok:false}
      report.push(entry)
      try {
        const res = await get('https://apis.data.go.kr/B553881/Parking_v1/'+type+'_v1?'+query,
          {redirect:'error', signal:AbortSignal.timeout(8000)})
        entry.status = res.status
        if (!res.ok) continue
        const data = await res.json()
        const body = data.response?.body ?? data.body ?? data
        const items = body[type]
        if (!Array.isArray(items)) continue
        entry.ok = true
        entry.total = Number(body.totalCount)
        entry.fields = Object.keys(items[0] || {}).filter(k=>/^[a-zA-Z_]+$/.test(k))
      } catch { /* 다음 구 또는 기능 확인 */ }
    }
  }
  return report
}
if (require.main === module) {
  inspect(process.env.TS_PARKING_KEY).then(report=>{
    console.log(report)
    if (report.some(r=>!r.ok)) process.exitCode = 1
  }).catch(()=>{console.error('TS_PARKING_KEY 설정을 확인하세요.');process.exitCode=1})
}
module.exports = {inspect}
