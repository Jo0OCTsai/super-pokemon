import test from 'node:test'
import assert from 'node:assert/strict'
import { parseOrder } from './order.mjs'

test('订单号只认 orderId，旧字段和空值无效',()=>{
  assert.deepEqual(parseOrder('GET','/orders/detail?orderId=A%26B'),{status:200,orderId:'A&B'})
  for (const query of ['id=42','orderId=','orderId=A&orderId=B'])
    assert.equal(parseOrder('GET','/orders/detail?'+query).status,400)
})
