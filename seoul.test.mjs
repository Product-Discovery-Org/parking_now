import test from 'node:test'
import assert from 'node:assert/strict'
import {readParking} from './feeds.cjs'
import {loadTS,live,status} from './ts-parking.cjs'
import {reader} from './server.cjs'
import {districts,sigungu} from './parking.js'

test('서울 시영 일괄 조회, 구별 표준 2페이지와 동시 요청 캐시',async()=>{
  const calls=[]
  const get=async url=>{
    calls.push(url)
    const query=new URL(url).searchParams
    if (url.includes('GetParkingInfo') || url.includes('GetParkInfo/')) {
      const api=url.includes('GetParkingInfo')?'GetParkingInfo':'GetParkInfo'
      const second=url.includes('/1001/2000/')
      const row=api==='GetParkingInfo'?[{ADDR:'강동구 성내동'}]:
        Array(second?1:1000).fill({PKLT_CD:second?'991':'990',ADDR:'강동구 성내동',LAT:37.53,LOT:127.12,PKLT_NM:second?'두번째':'첫번째'})
      return Response.json({[api]:{RESULT:{CODE:'INFO-000'},list_total_count:api==='GetParkingInfo'?1:1001,row}})
    }
    if (query.get('instt_code')==='3240000') {
      const pageNo=+query.get('pageNo')
      return Response.json({body:{pageNo,totalCount:1001,items:{item:Array(pageNo===1?1000:1).fill({
        prkplceNo:'123-'+pageNo,prkplceNm:'표준'+pageNo,latitude:37.53,longitude:127.12})}}})
    }
    if (url.includes('citydata')) return Response.json({CITYDATA:{PRK_STTS:[]}})
    return Response.json({header:{resultCode:'03'}})
  }
  const read=reader('key',{standardKey:'key'},get)
  const [a,b]=await Promise.all([read(),read()])
  assert.equal(a,b)
  assert.equal(calls.length,32)
  const {lots,sources}=JSON.parse(a.json)
  assert.equal(sources.filter(s=>s.api==='standard' && s.ok).length,25)
  assert.equal(lots.filter(l=>l.district==='강동구').length,4)
  assert.equal(new Set(sigungu).size,25)
})

test('공단 서울 실시간 1회, 주소 대체와 시각 없는 잔여면 차단',async()=>{
  let liveCalls=0
  const get=async url=>{
    const q=new URL(url).searchParams
    const api=url.includes(live)?live:status
    if (api===live) {liveCalls++;assert.equal(q.has('sigunguCd'),false)}
    const area=districts[sigungu.indexOf(Number(q.get('sigunguCd')))]
    const data=api===live?[{prk_center_id:'12-34',pkfc_ParkingLots_total:'9',pkfc_Available_ParkingLots_total:'3'}]:
      area==='중구'?[{prk_center_id:'12-34',prk_plce_adres_sido:'서울특별시',prk_plce_adres_sigungu:area,prk_plce_nm:'',
      prk_plce_adres:'서울특별시 중구 테스트길',prk_plce_entrc_la:37.56,prk_plce_entrc_lo:127}]:[]
    return Response.json({pageNo:1,resultCode:0,totalCount:data.length,[api]:data})
  }
  const {lots,rows}=await readParking(null,get,{tsKey:'key'})
  assert.equal(liveCalls,1)
  assert.match(lots.at(-1).name,/테스트길/)
  assert.equal(rows[lots.at(-1).id].tsReason,'갱신 시각 미제공')
})

test('공단 현황의 마지막 일부 누락은 표시하고 실시간의 불완전 응답은 거부',async()=>{
  const get=()=>Response.json({pageNo:1,totalCount:3,resultCode:0,[status]:[{}],[live]:[{}]})
  assert.equal((await loadTS(get,'key',status,'강동구')).missing,2)
  await assert.rejects(loadTS(get,'key',live,'서울'))
})

test('첫 조회는 서울시 선응답 후 공단 통합 결과로 전환한다',async()=>{
  let resume
  let background
  const gate=new Promise(resolve=>{resume=resolve})
  const read=reader('key',{tsKey:'test'},async url=>{
    if (url.includes('citydata')) return Response.json({CITYDATA:{PRK_STTS:[]}})
    if (url.includes('GetPark')) {
      const api=url.includes('GetParkingInfo')?'GetParkingInfo':'GetParkInfo'
      return Response.json({[api]:{RESULT:{CODE:'INFO-000'},row:[{ADDR:'중구 테스트'}]}})
    }
    await gate
    return Response.json({pageNo:1,resultCode:0,totalCount:0})
  }, task=>{background=task})
  assert.equal(JSON.parse((await read()).json).pending,true)
  assert.ok(background instanceof Promise)
  resume()
  await background
  const full=JSON.parse((await read()).json)
  assert.equal(full.pending,undefined)
  assert.equal(full.sources.filter(s=>s.api===status && s.ok).length,25)
})

test('서울시 선응답이 실패하면 진행 중인 공단 통합 결과를 공유한다',async()=>{
  let liveCalls=0
  const read=reader('key',{tsKey:'test'},async url=>{
    if (new URL(url).hostname==='openapi.seoul.go.kr') throw Error('서울시 조회 실패')
    if (url.includes(live)) liveCalls++
    return Response.json({pageNo:1,resultCode:0,totalCount:0})
  })
  const [a,b]=await Promise.all([read(),read()])
  assert.equal(a,b)
  const full=JSON.parse(a.json)
  assert.equal(full.pending,undefined)
  assert.equal(full.sources.filter(s=>s.api===status && s.ok).length,25)
  assert.equal(liveCalls,1)
})
