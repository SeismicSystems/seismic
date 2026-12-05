// Live tests under every post-quantum (ML-DSA-65) signing method, plus the
// post-quantum node features. All of it needs a post-quantum node: one that
// accepts ML-DSA-65 signatures, funds the post-quantum dev accounts and has
// the 0x6B precompile.
import { describe } from 'bun:test'

import {
  PQ_NODE_TESTS,
  PQ_SIGNING_METHODS,
  describeNodeTests,
  describeSigningMethod,
  useNode,
} from '@test/live-suite.ts'

const node = useNode()

describe('PQ signing methods', () => {
  for (const method of PQ_SIGNING_METHODS) {
    describeSigningMethod(node, method)
  }
})

describe('PQ node features', () => describeNodeTests(node, PQ_NODE_TESTS))
