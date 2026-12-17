import test from 'node:test'
import assert from 'node:assert/strict'
import { normalize, readParking, handler } from './server.cjs'
import { recommend, market, facilities, districts } from './parking.js'
import { readFileSync } from 'node:fs'
import { get } from 'node:https'
import vm from 'node:vm'

const sample = { PRK_STTS_YN:'1', TPKCT:'19', NOW_PRK_VHCL_CNT:2, NOW_PRK_VHCL_UPDT_TM:'2026-12-16 17:00:29' }
const now = Date.parse('2026-12-16T08:00:29Z')
test('서울 시각, 추정 잔여면, 만차, 미연계 및 비정상 값',()=>{
  assert.deepEqual(normalize(sample), { spaces:17, updated:now })
  assert.equal(normalize({...sample,NOW_PRK_VHCL_CNT:19}).spaces,0)
  for (const row of [{PRK_STTS_YN:0},{TPKCT:0},...['',null,-1,1.2,20,false].map(NOW_PRK_VHCL_CNT=>({NOW_PRK_VHCL_CNT}))])
    assert.equal(normalize({...sample,...row}).spaces,null)
  for (const stamp of ['2026-02-30 12:20:00',null,''])
    assert.equal(normalize({...sample,NOW_PRK_VHCL_UPDT_TM:stamp}).updated,null)
})
test('구별 부분 실패, 코드 매칭 및 확장된 추천 순서',async()=>{
  const {rows} = await readParking('test',async (url,options)=>{
    assert.equal(options.redirect,'error')
    if(decodeURIComponent(url).endsWith('/중구')) throw Error()
    return Response.json({GetParkingInfo:{RESULT:{CODE:'INFO-000'},row:[
      {...sample,PKLT_CD:1452019},{...sample,PKLT_CD:'1210657'}
    ]}})
  })
  const result = recommend(rows,market,now)
  assert.deepEqual(result.available.map(l=>l.id),['cheong3','cheong5'])
  assert.equal(result.excluded.find(l=>l.id==='park').reason,'조회 실패')
  assert.equal(rows.jongmyo.spaces,null)
  assert.equal(recommend(rows,facilities[3].point,now).available[0].id,'cheong5')
})
test('서울시 오류 응답 및 비공개 파일 차단, 예외 내용 미반환',async()=>{
  await assert.rejects(readParking('test',async()=>Response.json({RESULT:{CODE:'ERROR'}})),/조회 실패/)
  const serve = handler(()=>{ throw Error('private detail') })
  for(const url of ['/.env','/.local.pem','/server.cjs','/source.js','/../.env','/api/parking']){
    const res={setHeader(){},writeHead(status){this.status=status;return this},end(data){this.data=data}}
    await serve({method:'GET',url},res)
    assert.equal(res.status,url==='/api/parking'?502:404)
    assert.ok(!String(res.data).includes('private detail'))
  }
})

test('로컬 HTTPS 실제 응답 → 화면 스크립트 → 위치 거부와 허용', {skip:!process.env.LIVE_TEST}, async()=>{
  const ca=readFileSync(process.env.TLS_CERT || '.local.pem')
  const read=path=>new Promise((resolve,reject)=>{
    get('https://127.0.0.1:'+(process.env.PORT || 8181)+path,{ca},res=>{
      let body=''
      res.on('data',chunk=>body+=chunk)
      res.on('end',()=>res.statusCode===200?resolve(body):reject(Error('HTTP '+res.statusCode)))
    }).on('error',reject)
  })
  const html=await read('/')
  // 최초 수집 시 서울시 선응답 다음의 전체 자료를 검사한다.
  for (let i=0; i<36 && JSON.parse(await read('/api/parking')).pending; i++)
    await new Promise(resolve=>setTimeout(resolve,5000))
  const elements=Object.fromEntries([...html.matchAll(/id="([^"]+)"/g)].map(m=>[m[1],{}]))
  let pending, rows, allow=false
  const context=vm.createContext({
    document:{getElementById:id=>elements[id],addEventListener(){}},
    navigator:{geolocation:{getCurrentPosition(ok,deny){
      allow?ok({coords:{latitude:37.56693,longitude:127.00439}}):deny({code:1})
    }}},setInterval(){},setTimeout(){},AbortSignal,
    fetch:path=>pending=read(path).then(body=>{rows=JSON.parse(body);return Response.json(rows)})
  })
  for(const [,path] of html.matchAll(/<script src="\.([^"]+)"/g))
    vm.runInContext(await read(path),context)
  async function check(origin){
    await pending
    await new Promise(resolve=>setImmediate(resolve))
    const {lots, sources, rows:values} = rows
    assert.ok(lots.length >= 4)
    assert.equal(new Set(lots.map(l=>l.id)).size,lots.length)
    assert.ok(sources.some(f=>f.ok && f.received))
    const {available}=recommend(values,origin,Date.now(),lots)
    const output=elements.results.innerHTML
    if (process.env.TS_LIVE_TEST) {
      for (const area of ['종로구','중구']) {
        for (const api of ['PrkSttusInfo','PrkRealtimeInfo']) {
          const feed=sources.find(f=>f.area===area && f.api===api)
          assert.ok(feed?.ok && feed.linked>0)
          console.log(area,api,feed.received,feed.linked,feed.added)
        }
      }
      assert.match(elements.feeds.textContent,/공단 실시간 · 중구 .*미연결/)
      const linked=lots.find(l=>l.ts==='갱신 시각 미제공' && l.id.startsWith('ts-'))
      assert.ok(linked)
      elements.search.value=linked.name
      elements.search.oninput()
      assert.match(elements.results.innerHTML,/교통안전공단 · 갱신 시각 미제공/)
      elements.search.value=''
      elements.search.oninput()
      assert.ok(lots.some(l=>l.id.startsWith('ts-')))
      assert.ok(available.every(l=>!l.id.startsWith('ts-')))
    }
    assert.equal(output.match(/<article class=/g)?.length,Math.min(30,lots.length))
    assert.equal(output.match(/href=/g)?.length??0,Math.min(available.length,Math.max(5,30-(lots.length-available.length))))
    if (available.length) assert.ok(output.includes('<h3>'+available[0].name+'</h3>') && output.indexOf(available[0].name)===output.indexOf('<h3>')+4)
    console.log('추천',available.slice(0,3).map(l=>[l.name,l.spaces,l.meters]))
  }
  await check(market)
  assert.match(elements.location.textContent,/권한 거부/)
  assert.ok(districts.every(name=>rows.lots.some(l=>l.district===name)))
  assert.ok(elements.counts.textContent.includes('서울 전체 '+rows.lots.length+'곳'))
  elements.search.value='훈련원'
  elements.search.oninput()
  assert.match(elements.results.innerHTML,/훈련원공원/)
  elements.search.value='일치없음0000'
  elements.search.oninput()
  assert.match(elements.results.innerHTML,/검색 결과가 없습니다/)
  elements.search.value=''
  elements.search.oninput()
  elements.more.onclick()
  assert.equal(elements.results.innerHTML.match(/<article class=/g).length,Math.min(rows.lots.length,60))
  elements.search.oninput()
  allow=true
  elements.refresh.onclick()
  await check(facilities[1].point)
  assert.match(elements.location.textContent,/현재 위치/)
})

import { merge } from './feeds.cjs'
test('노상 구획·다른 코드 중복 병합, 시설 전용 정보와 잘못된 좌표 제외',()=>{
  const lot={PKLT_CD:'777',PKLT_NM:'동쪽 공영주차장(시)',LAT:37.57,LOT:127}
  const city={PRK_CD:'888',PRK_NM:lot.PKLT_NM,LAT:37.57,LNG:127.001,ADDRESS:'종로구 예지동',CUR_PRK_CNT:'10',CUR_PRK_YN:'Y'}
  const {lots,rows}=merge([
    {api:'GetParkInfo',area:'종로구',data:[lot,{...lot,LOT:127.0001},{...lot,PKLT_CD:'555',LAT:0}]},
    {api:'citydata',area:'광장(전통)시장',data:[city,{...city,PRK_CD:'999',PRK_NM:'서쪽'}]},
    {api:'GetParkingInfo',area:'종로구',data:[{...sample,PKLT_CD:'777'}]}
  ])
  assert.equal(lots.length,6)
  assert.equal(rows['lot-777'].spaces,17)
  assert.equal(rows['lot-999'],undefined)
  assert.equal(recommend(rows,market,now,lots).available.length,1)
})
test('시영·도시 장애 중 안내 유지, 선택 키는 해당 제공자에게만 전송',async()=>{
  const {lots,rows,sources}=await readParking('seoul',async(url,options)=>{
    if(url.includes('GetParkInfo') && decodeURI(url).endsWith('/종로구'))
      return Response.json({GetParkInfo:{RESULT:{CODE:'INFO-000'},row:[{PKLT_CD:'789',PKLT_NM:'공원',LAT:37.57,LOT:127}]}})
    if(url.startsWith('https://api.data.go.kr/') && url.includes('3000000') && url.includes('serviceKey=stdkey'))
      return Response.json({response:{body:{items:[{prkplceNo:'100-1-000030',prkplceNm:'광장',latitude:37.57,longitude:127}]}}})
    if(url.startsWith('https://dapi.kakao.com/') && options.headers.Authorization==='KakaoAK localkey')
      return Response.json({documents:[{id:'123',place_name:'상가',address_name:'서울 중구 광희동',y:37.57,x:127}]})
    throw Error('통신 오류')
  },{standardKey:'stdkey',kakaoKey:'localkey'})
  assert.equal(lots.length,7)
  assert.equal(sources.filter(f=>f.ok).length,3)
  assert.equal(recommend(rows,market,now,lots).available.length,0)
  assert.doesNotMatch(JSON.stringify({lots,rows,sources}),/stdkey|localkey|통신 오류/)
})

import { inspect } from './check-ts.cjs'
test('표준데이터와 교통안전공단 요청에서 인코딩된 인증키를 그대로 보존', async()=>{
  const key='test%2Bpart%2fend%3D%3D'
  const queries=[]
  const get=async url=>{
    queries.push(new URL(url).search.slice(1).split('&'))
    return Response.json({body:{items:{item:[{}]},totalCount:1,PrkSttusInfo:[],PrkRealtimeInfo:[]}})
  }
  const {sources}=await readParking(null,get,{standardKey:key})
  assert.deepEqual(sources.map(s=>s.received),Array(25).fill(1))
  await inspect(key,get)
  assert.equal(queries.length,29)
  for(const parts of queries){
    assert.deepEqual(parts.filter(p=>p.startsWith('serviceKey=')),['serviceKey='+key])
    assert.ok(parts.includes('pageNo=1'))
  }
})

test('교통안전공단 승인 후 점검 도구는 일부 실패에도 원문과 키를 출력하지 않음',async()=>{
  const result=await inspect('example-secret',async url=>{
    if(url.includes('PrkRealtimeInfo')) return new Response('example-secret',{status:401})
    return Response.json({body:{totalCount:1,PrkSttusInfo:[{name:'example-secret'}]}})
  })
  assert.equal(result.length,4)
  assert.equal(result.filter(r=>r.ok).length,2)
  assert.doesNotMatch(JSON.stringify(result),/example-secret/)
})

test('동일 시설의 구획 수신 순서가 바뀌어도 거리와 대표 좌표가 동일',()=>{
  const points=[127.001,127.003,127.002].map(LOT=>({PKLT_NM:'노상',PKLT_CD:'777',LAT:37.57,LOT}))
  const read=data=>merge([{api:'GetParkInfo',area:'중구',data}]).lots
  assert.deepEqual(read(points),read(points.toReversed()))
  assert.deepEqual(read(points).at(-1).point,[37.57,127.001])
})

test('일부 출처가 실패하면 기존 카드를 유지하고 복구까지 다시 읽는다',async()=>{
  const html = readFileSync('index.html','utf8')
  const els = Object.fromEntries([...html.matchAll(/id="([^"]+)"/g)].map(([,id])=>[id,{}]))
  const timers = []
  const sampleRows = {jongmyo:{spaces:3,updated:Date.now()}}
  const responses = [
    {rows:sampleRows,sources:[{api:'PrkSttusInfo',area:'종로구',ok:false}]},
    new Error('temporary'),
    {rows:sampleRows,sources:[{api:'PrkSttusInfo',area:'종로구',ok:true,received:1,linked:1,added:0}]}
  ]
  const context = vm.createContext({
    read:async()=>{const data=responses.shift(); if(data instanceof Error) throw data; return data},
    document:{getElementById:id=>els[id],addEventListener(){}},
    navigator:{},setInterval(){},setTimeout:(fn,delay)=>timers.push({fn,delay})
  })
  vm.runInContext(readFileSync('parking.js','utf8'),context)
  vm.runInContext("const source={label:'서울시 제공',read}",context)
  vm.runInContext(readFileSync('app.js','utf8'),context)
  await new Promise(resolve=>setImmediate(resolve))
  assert.match(els.counts.textContent,/조회 실패 1건/)
  const cards = els.results.innerHTML
  for (let i=0;i<2;i++) {
    const {fn,delay} = timers.shift()
    assert.equal(delay,31000)
    fn()
    await new Promise(resolve=>setImmediate(resolve))
    assert.equal(els.results.innerHTML,cards)
  }
  assert.doesNotMatch(els.counts.textContent,/조회 실패/)
  assert.equal(timers.length,0)
})
