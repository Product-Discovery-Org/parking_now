async function searchLocations(query, key, get = fetch) {
  const params = new URLSearchParams({query, size:'5'})
  const responses = await Promise.allSettled(['address','keyword'].map(async type=>{
    const response = await get('https://dapi.kakao.com/v2/local/search/'+type+'.json?'+params, {
      headers:{Authorization:'KakaoAK '+key}, signal:AbortSignal.timeout(5000), redirect:'error'
    })
    if (!response.ok) throw Error()
    const {documents} = await response.json()
    if (!Array.isArray(documents)) throw Error()
    return documents.flatMap(doc=>{
      const lat = Number(doc.y), lon = Number(doc.x)
      const address = doc.road_address_name || doc.road_address?.address_name || doc.address_name
      const name = doc.place_name || address
      if (typeof name !== 'string' || !name.trim() || !(lat>=33 && lat<=39 && lon>=124 && lon<=132)) return []
      return [{name, address:typeof address==='string' && address!==name ? address : '', point:[lat,lon]}]
    })
  }))
  const places = responses.flatMap(result=>result.value || [])
  const partial = responses.some(result=>result.status==='rejected')
  if (partial && !places.length) throw Error()
  return {places,partial}
}

async function locationRequest(req,res,key,get) {
  res.setHeader('Content-Type','application/json')
  const fail = (status,error)=>res.writeHead(status).end(JSON.stringify({error}))
  if (!key) return fail(503,'missing_key')
  if (req.headers['content-type']!=='application/json') return fail(415,'invalid')
  let query
  try {
    let body = ''
    req.setEncoding('utf8')
    for await (const chunk of req) {
      body += chunk
      if (body.length>1024) return fail(413,'invalid')
    }
    query = JSON.parse(body).query.trim()
    if (!query || query.length>100) return fail(400,'invalid')
  } catch { return fail(400,'invalid') }
  try { res.end(JSON.stringify(await searchLocations(query,key,get))) }
  catch { fail(502,'unavailable') }
}
module.exports = { locationRequest }
