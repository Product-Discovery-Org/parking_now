// 교체 계약: 시설 ID별 잔여면과 원천 갱신 시각(Unix ms)을 반환한다.
// 실제 연동 시 키는 서버에 두고, 조회 시각으로 누락된 갱신 시각을 채우지 않는다.
const source = {
  label: '모의 데이터',
  mock: true,
  async read(scenario, now = Date.now()) {
    const jongmyo = { spaces: 3, updated: now - 42000 }
    const park = { spaces: 18, updated: now - 92000 }
    switch (scenario) {
      case 'full': jongmyo.spaces = 0; break
      case 'stale': jongmyo.updated = now - 301000; break
      case 'missing': return { jongmyo }
      case 'none': jongmyo.spaces = 0; park.spaces = null; break
      case 'error': throw new Error('조회 실패')
    }
    return { jongmyo, park }
  }
}

if (typeof module !== "undefined") module.exports = { source }
