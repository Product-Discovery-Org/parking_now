import test from 'node:test'
import assert from 'node:assert/strict'
import { market, facilities, recommend, classify, directions } from './parking.js'
import { source } from './source.js'
const now = 1800000000000
const run = async (scenario, origin=market) => recommend(await source.read(scenario,now),origin,now,facilities.slice(0,2))
test('모의 출처와 검색 없는 기본 추천 및 대안',async()=>{
  assert.equal(source.label,'모의 데이터')
  assert.deepEqual((await run()).available.map(l=>[l.id,l.spaces]),[['jongmyo',3],['park',18]])
})
test('현재 위치에 따라 추천 역전',async()=>{
  const [first] = (await run('default',facilities[1].point)).available
  assert.equal(first.id,'park')
  assert.equal(first.meters,0)
})
test('만차 제외 및 대안 승격',async()=>{
  const r = await run('full')
  assert.equal(r.excluded[0].spaces,0)
  assert.deepEqual(r.available.map(l=>l.id),['park'])
})
test('300초 유효, 301초부터 만료, 열린 화면에서 모두 만료',async()=>{
  const row = { spaces:3, updated:now }
  assert.equal(classify(row,now+300000).spaces,3)
  assert.equal(classify(row,now+301000).reason,'정보 지연')
  assert.equal(recommend(await source.read('',now),market,now+301000).available.length,0)
  assert.equal((await run('stale')).excluded[0].id,'jongmyo')
})
test('누락, 미래 시각, 음수, 소수, 문자열, 오래된 만차는 확인 불가',async()=>{
  for(const row of [undefined,{spaces:1},{spaces:2,updated:now+1},{spaces:0,updated:now-301000},
    ...[null,undefined,-1,1.5,'3'].map(spaces=>({spaces,updated:now}))])
    assert.ok(classify(row,now).reason)
  assert.equal((await run('missing')).excluded[0].id,'park')
  assert.equal((await run('none')).available.length,0)
})
test('조회 오류와 재시도',async()=>{
  await assert.rejects(run('error'),/조회 실패/)
  assert.equal((await run()).available.length,2)
})
test('카카오맵 두 시설 좌표 순서 및 검증된 입구 우선 사용',()=>{
  for(const lot of facilities){
    assert.equal(decodeURIComponent(directions(lot)), 'https://map.kakao.com/link/to/'+lot.name+','+lot.point.join(','))
    assert.ok(decodeURIComponent(directions({...lot,entrance:[37,127]})).endsWith('차량 입구,37,127'))
  }
})

import { readFileSync } from 'node:fs'
import vm from 'node:vm'
async function page(getCurrentPosition) {
  const html = readFileSync('index.html','utf8')
  const elements = Object.fromEntries([...html.matchAll(/id="([^"]+)"/g)].map(m=>[m[1],{}]))
  let scenario = 'default'
  const context = vm.createContext({
    AbortSignal,
    fetch: async url => {
      assert.equal(url, '/api/parking')
      return { ok:true, json:()=>source.read(scenario) }
    },
    navigator:{ geolocation:{ getCurrentPosition } },
    document:{ getElementById:id=>elements[id], addEventListener(){} },
    setInterval(){}
  })
  for (const [,path] of html.matchAll(/<script src="([^"]+)"/g))
    vm.runInContext(readFileSync(path,'utf8'),context)
  await new Promise(resolve=>setImmediate(resolve))
  elements.selectScenario = async value => {
    scenario = value
    await vm.runInContext('refresh()',context)
  }
  return elements
}
test('권한 거부 후 검색 없이 시장 기준 추천 및 갱신 시각 표시',async()=>{
  const el = await page((ok,deny)=>deny({code:1}))
  assert.equal(el.label.textContent,'서울시 제공')
  assert.equal(el.location.textContent,'광장시장 기준 · 위치 권한 거부')
  assert.match(el.results.innerHTML,/종묘 공영주차장[\s\S]+3자리 남음[\s\S]+마지막 갱신 \d\d:\d\d:\d\d[\s\S]+다른 주차장/)
  assert.equal(el.results.innerHTML.match(/차량 입구 미확인/g).length,2)
})
test('위치 승인 후 대안 순서와 모의 상황별 카드 및 오류 복구',async()=>{
  const el = await page(ok=>ok({coords:{latitude:37.56693,longitude:127.00439}}))
  assert.equal(el.location.textContent,'현재 위치 기준')
  assert.match(el.results.innerHTML,/<h3>훈련원공원 공영주차장<\/h3>[\s\S]+다른 주차장[\s\S]+종묘/)
  for(const [value,pattern,links] of [
    ['full',/추천 제외[\s\S]+만차/,1],['stale',/확인 불가[\s\S]+정보 지연/,1],
    ['missing',/빈자리 미제공[\s\S]+시설 정보만 제공/,1],['none',/추천할 주차장이 없습니다/,0],
    ['error',/불러오지 못했습니다/,0],['default',/가장 가까운 추천/,2]
  ]) {
    await el.selectScenario(value)
    assert.match(el.results.innerHTML,pattern)
    assert.equal(el.results.innerHTML.match(/href=/g)?.length??0,links)
  }
})

test('권한 거부 후 새로고침에서 GPS를 다시 확인하고 추천 재정렬',async()=>{
  let requests=0
  const el=await page((ok,deny)=>{
    if (++requests===1) return deny({code:1})
    ok({coords:{latitude:37.56692913,longitude:127.0043893}})
  })
  assert.match(el.location.textContent,/위치 권한 거부/)
  el.refresh.onclick()
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(requests,2)
  assert.equal(el.location.textContent,'현재 위치 기준')
  assert.match(el.results.innerHTML,/<h3>훈련원공원[^]*?<span>0m/)
})
