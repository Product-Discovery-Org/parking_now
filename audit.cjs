const {get}=require('node:https')
const {readFileSync}=require('node:fs')
const {districts, classify, recommend, distance, market}=require('./parking.js')
const assert=require('node:assert/strict')
const read=()=>new Promise((resolve,reject)=>{
  const start=performance.now()
  get('https://127.0.0.1:'+(process.env.PORT||8181)+'/api/parking',
    {ca:readFileSync(process.env.TLS_CERT||'.local.pem')},res=>{
      res.on('error',reject)
      let data=''
      res.setEncoding('utf8')
      res.on('data',s=>data+=s)
      res.on('end',()=>{
        try {
          if (res.statusCode!==200) throw Error('조회 실패 (HTTP '+res.statusCode+')')
          let payload
          try { payload=JSON.parse(data) } catch { throw Error('잘못된 JSON 응답') }
          if (!Array.isArray(payload?.lots) || !Array.isArray(payload.sources) ||
              !payload.rows || typeof payload.rows!=='object' || Array.isArray(payload.rows))
            throw Error('잘못된 주차장 응답')
          resolve({data:payload,ms:Math.round(performance.now()-start)})
        } catch (error) { reject(error) }
      })
    }).on('error',reject)
})
;(async()=>{
  let result=await read()
  for(let n=0; result.data.pending && n<36; n++) {
    await new Promise(resolve=>setTimeout(resolve,5000))
    result=await read()
  }
  const {data:{lots,rows,sources,pending},ms}=result
  if (pending) throw Error('수집 중')
  const warm=await read()
  const now=Date.now()
  assert.equal(new Set(lots.map(l=>l.id)).size,lots.length)
  const failed=sources.filter(s=>!s.ok).map(s=>s.area+' '+s.api)
  console.log('공단 현황 합계 대비 부족',sources.filter(s=>s.missing).map(s=>s.area+' '+s.missing+'행').join(', ')||'없음','· 공단 실시간 구 미분류',sources.find(s=>s.area==='서울 미분류')?.received,'행\n')
  const start=performance.now()
  const {available}=recommend(rows,market,now,lots)
  const elapsed=Math.round(performance.now()-start)
  console.log('# 서울 주차장 API 실측\n')
  console.log(new Date(now).toLocaleString('ko-KR',{timeZone:'Asia/Seoul'}),'KST · HTTPS 전체 응답 및 JSON 변환',ms,'ms / 재조회',warm.ms,'ms · 전체 추천 정렬',elapsed,'ms · 추천',available.length,'곳\n')
  console.log('실패',failed.join(', ')||'없음','\n')
  console.log('실시간은 시·공단 중 한 곳 이상 연결한 시설 수, 유효는 시각과 수치가 유효한 서울시 시설 수(만차 포함). 시·공단 열은 연결/수신 행, 표준·공단현황은 수신 행. 병합은 구별 시설 중 중복 ID·근접 이름·노상 구획 등 합산(도시데이터 별도). 의심은 동일 구 내 공백·공영·민영·주차장·(시/구) 제외 동명 60m 이내 잔여 쌍. –는 조회 실패.\n')
  console.log('|구|통합|실시간|비율|유효|시|공단|표준|공단현황|병합|의심|')
  console.log('|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|')
  const totals=Array(11).fill(0)
  function line(name,v) {
    const [n,l,valid,sl,s,tl,t,std,f,m,d]=v
    const pair=(a,b)=>b==null?'–':a+'/'+b
    console.log('|'+[name,n,l,n?(100*l/n).toFixed(2)+'%':'–',valid,pair(sl,s),pair(tl,t),std??'–',f??'–',m,d].join('|')+'|')
  }
  for (const area of districts) {
    const group=lots.filter(l=>l.district===area)
    const feeds=sources.filter(s=>s.area===area)
    const feed=api=>feeds.find(s=>s.api===api && s.ok)
    const city=feed('GetParkingInfo'),ts=feed('PrkRealtimeInfo')
    const names=new Map()
    let dup=0
    for (const l of group) {
      const k=l.name.replace(/\s|공영|민영|주차장|\([시구]\)/g,'')
      if (!k) continue
      if (!names.has(k)) names.set(k,[])
      const points=names.get(k)
      dup+=points.filter(p=>distance(p,l.point)<=60).length
      points.push(l.point)
    }
    const v=[group.length,group.filter(l=>l.tsLinked||l.seoulLinked).length,
      group.filter(l=>!classify(rows[l.id],now).reason).length,city?.linked,city?.received,ts?.linked,ts?.received,
      feed('standard')?.received,feed('PrkSttusInfo')?.received,
      feeds.reduce((sum,s)=>sum+(s.merged||0)+(s.duplicates||0)+(s.api==='PrkSttusInfo'?s.linked:0),0),dup]
    line(area,v)
    v.forEach((x,i)=>totals[i]+=x||0)
  }
  line('합계',totals)
  console.log('\n통합 ID 중복 0건. 원천 행과 통합 수는 이름·좌표 누락, 구획 중복, 출처 간 병합 등으로 차이가 난다.')
})().catch(e=>{console.error('감사 실패',e.code||e.message);process.exitCode=1})
