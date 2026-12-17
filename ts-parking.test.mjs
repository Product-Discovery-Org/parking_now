import test from 'node:test'
import assert from 'node:assert/strict'
import {merge,readParking} from './feeds.cjs'
import {market,recommend} from './parking.js'
import {loadTS,status,live,facilityCache} from './ts-parking.cjs'

const area='종로구'
const facility={prk_center_id:'03135-11291-00001-00-1',prk_plce_adres_sido:'서울특별시',
  prk_plce_adres_sigungu:area,prk_plce_nm:'종묘',prk_plce_entrc_la:'37.5715',prk_plce_entrc_lo:'126.995'}
const reading={prk_center_id:facility.prk_center_id,pkfc_ParkingLots_total:'100',pkfc_Available_ParkingLots_total:'72'}
function combine(data,values,seoul=[]){
  return merge([...seoul,{api:status,area,data},{api:live,area,data:values}])
}
test('공단 ID 병합과 중복 제거, 시각 없는 공단 수치는 서울시 유효·만차·지연 정보를 대체하지 않음',()=>{
  const now=Date.parse('2026-12-16T12:00:00+09:00')
  for (const used of [5,10]){
    const seoul={api:'GetParkingInfo',area,data:[{PKLT_CD:'171730',PRK_STTS_YN:1,TPKCT:10,
      NOW_PRK_VHCL_CNT:used,NOW_PRK_VHCL_UPDT_TM:'2026-12-16 12:00:00'}]}
    const {lots,rows,sources}=combine([facility,facility],[reading,reading],[seoul])
    assert.equal(lots.length,4)
    assert.equal(sources.at(-1).linked,1)
    assert.equal(rows.jongmyo.spaces,10-used)
    assert.equal(recommend(rows,market,now,lots).available.length,used===5?1:0)
    assert.equal(recommend(rows,market,now+301000,lots).available.length,0)
  }
})
test('실시간 수치가 있어도 한 시설에 공단 후보가 둘이면 연결하지 않는다',()=>{
  const second={...facility,prk_center_id:'1-2',prk_plce_entrc_la:'37.5725'}
  const {lots,rows,sources}=combine([facility,second],[reading,{...reading,prk_center_id:second.prk_center_id}])
  assert.equal(sources.find(s=>s.api===status).ambiguous,2)
  assert.equal(sources.find(s=>s.api===live).linked,0)
  assert.equal(lots.find(l=>l.id==='jongmyo').tsLinked,undefined)
  assert.equal(rows.jongmyo,undefined)
})
test('공단 단독·수치 오류·상충·미매칭·주소 오류에 빈자리와 길찾기 추천 없음',()=>{
  const f={...facility,prk_plce_nm:'새 시설'}
  for(const [values,reason] of [[[reading],'갱신 시각 미제공'],[[{...reading,pkfc_ParkingLots_total:'0'}],'잔여면 수치 오류'],
    [[reading,{...reading,pkfc_Available_ParkingLots_total:'0'}],'중복 수치 충돌']]){
    const {lots,rows}=combine([f],values)
    assert.equal(lots.at(-1).ts,reason)
    assert.equal(rows[lots.at(-1).id].spaces,undefined)
    assert.equal(recommend(rows,market,Date.now(),lots).available.length,0)
  }
  for(const data of [[f,facility],[{...f,prk_plce_adres_sigungu:'중구'}],[{...f,prk_plce_nm:''}],
    [{...f,prk_plce_entrc_la:null}],undefined])
    assert.equal(combine(data,[reading]).lots.length,4)
  const basic = combine([{...f,prk_center_id:'1-2'}],[reading])
  assert.equal(basic.lots.length,5)
  assert.equal(basic.sources.at(-1).linked,0)
  assert.equal(combine([facility],undefined).lots[0].ts,'실시간 조회 실패')
})
test('공단 페이지 합산, 응답 누락 및 오류 코드 거부',async()=>{
  const page=(pageNo,n,resultCode=0)=>Response.json({body:{pageNo,totalCount:1001,resultCode,
    [status]:Array(n).fill(facility)}})
  for(const second of [page(2,1),page(2,0),page(1,1),page(2,1,10)]){
    const ok=(await second.clone().json()).body
    const result=loadTS(url=>url.includes('pageNo=1&')?page(1,1000):second,'key',status,area)
    if(ok.pageNo===2 && ok.resultCode===0 && ok[status].length) assert.equal((await result).length,1001)
    else await assert.rejects(result)
  }
})
test('공단 인증키 단일 인코딩과 구별 장애 격리, 시설 성공만 캐시하고 실시간 재조회',async()=>{
  const options={tsKey:'test%2Bkey%3D',tsCache:facilityCache()}
  const calls=[]
  const get=async(url,opts)=>{
    calls.push([url,opts.redirect])
    if(url.includes('11140')) throw Error('secret')
    const api=url.includes(status)?status:live
    return Response.json({resultCode:'0',totalCount:'1',pageNo:'1',[api]:[api===status?facility:reading]})
  }
  for(let i=0;i<2;i++){
    const result=await readParking(null,get,options)
    assert.equal(result.sources.filter(s=>s.ok).length,49)
    assert.equal(result.lots[0].ts,'갱신 시각 미제공')
    assert.doesNotMatch(JSON.stringify(result),/test%2B|secret/)
  }
  assert.equal(calls.length,28)
  assert.ok(calls.every(([url,redirect])=>url.startsWith('https://apis.data.go.kr/') &&
    url.includes('?serviceKey=test%2Bkey%3D&') && redirect==='error'))
})
