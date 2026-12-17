import { waitUntil } from '@vercel/functions'
import server from '../server.cjs'

const read = server.reader(process.env.SEOUL_OPEN_API_KEY, {
  tsKey: process.env.TS_PARKING_KEY,
  standardKey: process.env.PARKING_STANDARD_KEY,
  kakaoKey: process.env.KAKAO_LOCAL_KEY
}, undefined, waitUntil)

export default server.handler(read)
