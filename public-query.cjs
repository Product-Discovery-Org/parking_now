function publicQuery(key, params) {
  // 공공데이터포털의 인코딩 키는 그대로 두고 원본 키만 인코딩한다.
  const encoded = /^(?:[A-Za-z0-9._~-]|%[0-9a-fA-F]{2})+$/.test(key) ? key : encodeURIComponent(key)
  return 'serviceKey=' + encoded + '&' + new URLSearchParams(params)
}

module.exports = { publicQuery }
