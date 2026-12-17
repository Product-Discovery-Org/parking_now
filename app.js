const byId = id => document.getElementById(id)
const search = byId('search')
let limit = 30, expires = Infinity
search.oninput = ()=>{ limit=30; render() }
byId('more').onclick = ()=>{ limit+=30; render() }
const results = byId('results')
byId('label').textContent = source.label
let pending = false
let loading = true, fixedOrigin = false, lots = facilities, feeds = []
function escapeHtml(value) {
  return value.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;')
}
let origin = market, rows = {}, failed = false, request = 0, locationRequest = 0
const time = new Intl.DateTimeFormat('ko-KR', {
  timeZone: 'Asia/Seoul', hourCycle: 'h23', hour: '2-digit', minute: '2-digit', second: '2-digit'
})

function card(lot, top = false) {
  const available = lot.spaces > 0
  const status = lot.reason === '시설 정보만 제공' ? '빈자리 미제공' : available ? lot.spaces + '자리 남음' : lot.reason ? '확인 불가' : '만차'
  const distance = lot.meters < 1000 ? lot.meters+'m' : (lot.meters/1000).toFixed(1)+'km'
  const stamp = Number.isFinite(lot.updated) && lot.updated > 0 && lot.updated <= Date.now()
    ? time.format(lot.updated) : '기록 없음'
  return `<article class="${top ? 'top' : ''}">
    ${top ? '<small>가장 가까운 추천</small>' : ''}
    <h3>${escapeHtml(lot.name)}</h3>
    <p>${escapeHtml(lot.address || lot.district)}</p>
    ${lot.ts ? '<p>교통안전공단 · '+escapeHtml(lot.ts)+'</p>' : ''}
    <div class="stats"><strong class="${available ? '' : 'off'}">${status}</strong> <span>${distance}</span></div>
    <p>${lot.fee == null ? '요금 확인 필요' : '1시간 '+lot.fee.toLocaleString('ko-KR')+'원'}${lot.reason === '시설 정보만 제공' || lot.reason?.startsWith('공단 ') ? '' : ' · 서울시 마지막 갱신 '+stamp}</p>
    ${available ? `<a target="_blank" rel="noopener noreferrer" href="${directions(lot)}">
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 10 22 2 14 22 11 13Z"/></svg>
      ${lot.entrance ? '차량 입구' : '시설 위치'} 길찾기</a>
      ${lot.entrance ? '' : '<footer>차량 입구 미확인 · 지도에서 진입로를 확인하세요.</footer>'}` :
      lot.reason && !lot.reason.startsWith('공단 ') ? '<footer>'+lot.reason+'</footer>' : ''}
  </article>`
}

function render() {
  byId('more').hidden = true
  if (loading || failed) {
    byId('counts').textContent = ''
    byId('coverage').hidden = true
    results.innerHTML = loading ? '<article>주차 정보를 확인하고 있습니다…</article>' :
      '<article><h3>주차 정보를 불러오지 못했습니다</h3><p>잠시 후 새로고침해 주세요.</p></article>'
    lastHtml = undefined
    return
  }
  const now = Date.now()
  const query = (search.value||'').trim().replace(/\s/g,'').toLowerCase()
  const selection = query ? lots.filter(l=>(l.district+l.name+(l.address||'')).replace(/\s/g,'').toLowerCase().includes(query)) : lots
  const { available, excluded } = recommend(rows, origin, now, selection)
  const valid = selection.filter(l => !classify(rows[l.id], now).reason).length
  expires = Infinity
  for (const {updated} of Object.values(rows)) {
    if (updated > now) expires = Math.min(expires,updated)
    else if (updated+301000 > now) expires = Math.min(expires,updated+301000)
  }
  const errors = feeds.filter(f => !f.ok).length
  byId('counts').textContent = (pending?'전국 표준·공단 수집 중 · ':'')+'서울 전체 '+selection.length+'곳 · 유효 수치 '+valid+'곳 · 추천 '+available.length+'곳'+
    (errors ? ' · 조회 실패 '+errors+'건' : '')
  byId('more').hidden = selection.length<=limit
  // 시 전역의 먼 추천이 주변 기본 시설을 모두 밀어내지 않도록 두 목록을 함께 확장한다.
  const recommendedCount = Math.min(available.length,Math.max(limit-excluded.length,limit/6))
  const shown = excluded.slice(0,limit-recommendedCount)
  byId('coverage').hidden = !feeds.length
  const titles = {PrkSttusInfo:'공단 현황',PrkRealtimeInfo:'공단 실시간',GetParkingInfo:'시영 실시간',GetParkInfo:'공영 안내',citydata:'도시데이터',standard:'전국 표준',kakao:'카카오 로컬'}
  byId('feeds').textContent = feeds.map(f => {
    const title = titles[f.api]+' · '+f.area+' '
    if (!f.ok) return title+'실패'
    const received = title+f.received+'행'+(f.missing?' · 원본 합계 대비 '+f.missing+'행 부족':'')
    if (f.api === 'PrkSttusInfo') return received+' · 기존 '+f.linked+'곳 · 신규 '+f.added+'곳'
    if (f.api === 'PrkRealtimeInfo') return received+' · 연결 '+f.linked+'곳 · 미연결·중복 '+(f.received-f.linked)+'행'
    return received
  }).join('\n')
  const html = !selection.length ? '<article>검색 결과가 없습니다.</article>' : (available.length ? card(available[0], true) :
    `<article><h3>지금 추천할 주차장이 없습니다</h3><p>잠시 후 새로고침해 주세요.</p></article>`) +
    (available.length > 1 ? '<h2>다른 주차장</h2>'+available.slice(1,recommendedCount).map(l=>card(l)).join('') : '') +
    (shown.length ? '<h2>추천 제외 · 가까운 시설</h2>'+shown.map(l=>card(l)).join('') : '')
  if (html !== lastHtml) { results.innerHTML = html; lastHtml = html }
}
let lastHtml
async function refresh(retries=6, background=false) {
  const id = ++request
  if (!background) { loading = true; render() }
  try {
    const next = await source.read()
    if (id !== request) return
    pending = !!next.pending
    rows = next.rows ?? next
    lots = next.lots ?? facilities
    feeds = next.sources ?? []
    byId('label').textContent = feeds.some(f=>f.ok && f.api.startsWith('Prk')) && !feeds.some(f=>f.ok && !f.api.startsWith('Prk'))
      ? '교통안전공단' : feeds.some(f=>f.ok && ['standard','kakao','PrkSttusInfo','PrkRealtimeInfo'].includes(f.api)) ? '여러 출처' : source.label
    failed = false
  } catch {
    if (id !== request) return
    if (!background) {
      rows = {}
      feeds = []
      pending = false
      failed = true
    }
  }
  loading = false
  if (retries > 0 && (pending || feeds.some(feed=>!feed.ok))) {
    // 일부 실패는 서버의 30초 통합 캐시가 만료된 뒤 다시 조회한다.
    setTimeout(()=>{ if (id===request) refresh(retries-1, true) },pending ? 10000 : 31000)
  } else pending = false
  render()
}

const placeQuery = byId('placeQuery'), places = byId('places'), placeStatus = byId('placeStatus')
let searchRequest = 0
function clearPlaces() {
  searchRequest++
  places.textContent = ''
  placeStatus.textContent = ''
}
placeQuery.oninput = clearPlaces
byId('placeForm').onsubmit = async event => {
  event.preventDefault()
  clearPlaces()
  const id = searchRequest
  const query = placeQuery.value.trim()
  if (!query) {
    placeStatus.textContent = '주소나 장소명을 입력하세요.'
    return
  }
  placeStatus.textContent = '위치를 검색하고 있습니다…'
  try {
    const response = await fetch('/api/location', {
      method:'POST', headers:{'Content-Type':'application/json'},
      body:JSON.stringify({query}), signal:AbortSignal.timeout(8000)
    })
    const data = await response.json()
    if (id !== searchRequest) return
    if (data.error === 'missing_key') {
      placeStatus.textContent = '카카오 검색 키가 등록되지 않았습니다. GPS로 검색할 수 있습니다.'
      return
    }
    if (!response.ok) throw Error()
    placeStatus.textContent = !data.places.length ? '검색 결과가 없습니다. 동네 이름을 함께 입력해 보세요.' :
      (data.partial ? '일부 결과만 불러왔습니다. ' : '')+'기준으로 사용할 위치를 선택하세요.'
    for (const {name,address,point} of data.places) {
      const button = document.createElement('button')
      button.textContent = address ? name+' · '+address : name
      button.onclick = () => {
        placeQuery.value = ''
        clearPlaces()
        locationRequest++
        fixedOrigin = true
        origin = point
        byId('location').textContent = '선택 위치 · '+button.textContent
        render()
      }
      places.append(button)
    }
  } catch {
    if (id === searchRequest) placeStatus.textContent = '위치 검색에 실패했습니다. 잠시 후 다시 시도하세요.'
  }
}
function locate() {
  clearPlaces()
  origin = market
  byId('location').textContent = '광장시장 기준 · 위치 확인 중'
  render()
  const id = ++locationRequest
  function finish(coords, reason) {
    if (id !== locationRequest) return
    origin = coords ? [coords.latitude, coords.longitude] : market
    byId('location').textContent = coords ? '현재 위치 기준' : '광장시장 기준 · '+reason
    render()
  }
  if (!navigator.geolocation) return finish(null, '위치 미지원')
  navigator.geolocation.getCurrentPosition(
    pos => finish(pos.coords),
    err => finish(null, err.code === 1 ? '위치 권한 거부' : '위치 확인 실패'),
    { timeout: 8000, enableHighAccuracy: true }
  )
}
byId('refresh').onclick = () => { refresh(); if (!fixedOrigin) locate() }
refresh()
locate()
setInterval(() => { if (!loading && !failed && Date.now()>=expires) render() }, 1000)
document.addEventListener('visibilitychange', render)
