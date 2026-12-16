const districts = '종로구 중구 용산구 성동구 광진구 동대문구 중랑구 성북구 강북구 도봉구 노원구 은평구 서대문구 마포구 양천구 강서구 구로구 금천구 영등포구 동작구 관악구 서초구 강남구 송파구 강동구'.split(' ')
const sigungu = [11110,11140,11170,11200,11215,11230,11260,11290,11305,11320,11350,11380,11410,11440,11470,11500,11530,11545,11560,11590,11620,11650,11680,11710,11740]
const market = [37.57003, 126.9996]
const facilities = [
  { id: 'jongmyo', code: '171730', district: '종로구', name: '종묘 공영주차장', point: [37.571504, 126.994969], entrance: null, fee: 4800 },
  { id: 'park', code: '171900', district: '중구', name: '훈련원공원 공영주차장', point: [37.56692913, 127.0043893], entrance: null, fee: 6600 },
  { id: 'cheong3', code: '1210657', district: '종로구', name: '청계3(북1) 공영주차장', point: [37.56882754, 126.9972633], entrance: null, fee: 9000 },
  { id: 'cheong5', code: '1452019', district: '종로구', name: '청계5(북1) 공영주차장', point: [37.56967102, 127.002583], entrance: null, fee: 9000 }
]

function distance([lat, lon], [y, x]) {
  const rad = Math.PI / 180
  const a = Math.sin((y-lat)*rad/2)**2 +
    Math.cos(lat*rad)*Math.cos(y*rad)*Math.sin((x-lon)*rad/2)**2
  return Math.round(12742000 * Math.asin(Math.sqrt(Math.min(1, a))))
}

function classify(row, now) {
  if (row?.tsReason) return { reason:'공단 '+row.tsReason }
  if (row?.failed) return { reason: '조회 실패' }
  const { spaces, updated } = row ?? {}
  if (!Number.isFinite(updated) || updated <= 0 || updated > now)
    return { reason: '갱신 시각 오류 또는 누락' }
  if (now - updated >= 301000) return { reason: '정보 지연' }
  if (!Number.isSafeInteger(spaces) || spaces < 0) return { reason: '잔여면 정보 없음' }
  return { spaces }
}

function recommend(rows, origin, now, lotsToCheck = facilities) {
  const lots = lotsToCheck.map(lot => ({
    ...lot, ...(lot.restricted ? { reason:'전용·제한 시설' } :
      !rows[lot.id] ? { reason:'시설 정보만 제공' } : classify(rows[lot.id], now)),
    updated: rows[lot.id]?.updated,
    meters: distance(origin, lot.entrance ?? lot.point)
  })).sort((a,b) => a.meters - b.meters)
  return { available: lots.filter(l => l.spaces > 0), excluded: lots.filter(l => !l.spaces) }
}

function directions(lot) {
  const name = lot.name + (lot.entrance ? ' 차량 입구' : '')
  return 'https://map.kakao.com/link/to/' + encodeURIComponent(name) + ',' + (lot.entrance ?? lot.point).join(',')
}

if (typeof module !== "undefined") module.exports = { districts, sigungu, distance, market, facilities, recommend, classify, directions }
