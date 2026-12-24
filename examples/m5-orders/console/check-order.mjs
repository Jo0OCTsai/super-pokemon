import test from 'node:test'
import assert from 'node:assert/strict'
import { orderRequest } from './order.mjs'

test('订单查询兼容新参数并保留订单号中的特殊字符',()=>{
  assert.deepEqual(orderRequest('A&B +7'),{method:'GET',target:'/orders/detail?orderId=A%26B+%2B7'})
})
test('空白订单号不会生成查询',()=>{
  assert.throws(()=>orderRequest('  '),/不能为空/)
})
