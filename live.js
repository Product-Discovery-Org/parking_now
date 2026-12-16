const source = {
  label: '서울시 제공',
  async read() {
    const response = await fetch('/api/parking', { cache: 'no-store', signal: AbortSignal.timeout(60000) })
    if (!response.ok) throw Error('조회 실패')
    return response.json()
  }
}
