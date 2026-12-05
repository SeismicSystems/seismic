// Live tests under every classic (secp256k1 ECDSA) signing method, plus the
// tests that sign nothing. On a node that predates ML-KEM, everything here
// passes except the `shielded (needs ML-KEM)` groups.
import { describe } from 'bun:test'

import {
  CLASSIC_SIGNING_METHODS,
  NODE_TESTS,
  describeNodeTests,
  describeSigningMethod,
  useNode,
} from '@test/live-suite.ts'

const node = useNode()

describe('Classic signing methods', () => {
  for (const method of CLASSIC_SIGNING_METHODS) {
    describeSigningMethod(node, method)
  }
})

describe('No signer', () => describeNodeTests(node, NODE_TESTS))
