import test from 'node:test'
import assert from 'node:assert/strict'
import {createServer, request} from 'node:https'
import vm from 'node:vm'
import {handler,tlsOptions} from './server.cjs'
import {source} from './source.js'

async function local(t,key,get) {
  const tls = tlsOptions()
  const server = createServer(tls,handler(()=>source.read(),key,get))
  await new Promise((resolve,reject)=>server.on('error',reject).listen(0,'127.0.0.1',resolve))
  t.after(()=>server.close())
  return (path,options={})=>new Promise((resolve,reject)=>{
    const req = request({host:'127.0.0.1',port:server.address().port,ca:tls.cert,path,
      method:options.method,headers:options.headers},res=>{
      let data = ''
      res.setEncoding('utf8')
      res.on('data',part=>data+=part)
      res.on('end',()=>resolve(new Response(data,{status:res.statusCode})))
    })
    req.on('error',reject)
    req.end(options.body)
  })
}

async function page(fetch) {
  const html = await (await fetch('/')).text()
  const el = Object.fromEntries([...html.matchAll(/id="([^"]+)"/g)].map(m=>[m[1],{}]))
  const buttons = []
  el.places = {append:b=>buttons.push(b),set textContent(v){buttons.length=0}}
  const context = vm.createContext({fetch,AbortSignal,setInterval(){},
    document:{getElementById:id=>el[id],addEventListener(){},createElement:()=>({})},
    navigator:{geolocation:{getCurrentPosition(ok){el.gpsChecks=(el.gpsChecks||0)+1;el.gpsResult=ok}}}})
  for (const [,path] of html.matchAll(/<script src="\.([^"]+)"/g))
    vm.runInContext(await (await fetch(path)).text(),context)
  el.submit = query=>{
    el.placeQuery.value=query
    return el.placeForm.onsubmit({preventDefault(){}})
  }
  el.buttons=buttons
  return el
}

test('HTTPS 주소·장소 선택 → 거리순 갱신과 새로고침 시 선택 유지',async t=>{
  const calls=[]
  const el = await page(await local(t,'mock-secret',async(url,options)=>{
    calls.push([new URL(url).searchParams.get('query'),options.headers.Authorization])
    return Response.json({documents:url.includes('/address.')?
      [{address_name:'서울 종로구 테스트길',y:'37.571504',x:'126.994969'}]:
      [{place_name:'훈련원공원',road_address_name:'서울 중구',y:'37.56692913',x:'127.0043893'}]})
  }))
  await el.submit('  서울 & 공원  ')
  assert.deepEqual(calls,Array(2).fill(['서울 & 공원','KakaoAK mock-secret']))
  assert.equal(el.buttons.length,2)
  el.buttons[0].onclick()
  assert.match(el.location.textContent,/서울 종로구 테스트길/)
  assert.match(el.results.innerHTML,/<h3>종묘[^]*?<span>0m/)
  await el.submit('공원')
  el.buttons[1].onclick()
  el.gpsResult({coords:{latitude:37.571504,longitude:126.994969}})
  assert.match(el.location.textContent,/선택 위치 · 훈련원공원/)
  assert.match(el.results.innerHTML,/<h3>훈련원공원[^]*?<span>0m[^]*?종묘/)
  el.refresh.onclick()
  await el.submit('공원')
  assert.match(el.location.textContent,/선택 위치/)
  assert.equal(el.gpsChecks,1)
  assert.match(el.results.innerHTML,/<h3>훈련원공원[^]*?<span>0m/)
})

test('미등록 키는 외부 호출 없이 안내하고 추천 유지',async t=>{
  let calls=0
  const el=await page(await local(t,undefined,()=>calls++))
  await el.submit('서울역')
  assert.equal(calls,0)
  assert.match(el.placeStatus.textContent,/키가 등록되지/)
  assert.match(el.results.innerHTML,/가장 가까운 추천/)
})

test('검색 결과 없음, 일부 실패, 전체 실패, 이전 요청 무시',async t=>{
  const el=await page(await local(t,'mock-secret',async url=>{
    const q=new URL(url).searchParams.get('query')
    if(q==='실패'||(q==='일부' && url.includes('/keyword.'))) throw Error('mock-secret')
    return Response.json({documents:q==='없음'?[]:[{address_name:'서울',x:127,y:37}]})
  }))
  await el.submit('없음')
  assert.match(el.placeStatus.textContent,/결과가 없습니다/)
  await el.submit('일부')
  assert.match(el.placeStatus.textContent,/일부 결과/)
  assert.equal(el.buttons.length,1)
  await el.submit('실패')
  assert.match(el.placeStatus.textContent,/검색에 실패/)
  assert.equal(el.buttons.length,0)
  const pending=el.submit('이전')
  el.placeQuery.oninput()
  await pending
  assert.equal(el.buttons.length,0)
  assert.equal(el.placeStatus.textContent,'')
})
