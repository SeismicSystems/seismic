// Compile only: verify published declarations resolve without workspace aliases.
import {
  ShieldedWalletProvider,
  useShieldedContract,
  useShieldedWallet,
  useShieldedWriteContract,
  useSignedReadContract,
} from 'seismic-react'
import type {
  UseShieldedContractConfig,
  UseShieldedWriteContractConfig,
  UseSignedReadContractConfig,
} from 'seismic-react'
import {
  createSeismicDevnet,
  localSeismicDevnet,
  sanvil,
  seismicTestnet,
} from 'seismic-react/rainbowkit'
import type { RainbowKitChain } from 'seismic-react/rainbowkit'

// @ts-expect-error: hook export is a function, not a string (would pass if unresolved as `any`)
const invalidHook: string = useShieldedWallet

const chains: RainbowKitChain[] = [
  seismicTestnet,
  sanvil,
  localSeismicDevnet,
  createSeismicDevnet({ nodeHost: 'fixture.invalid' }),
]

void [
  ShieldedWalletProvider,
  useShieldedContract,
  useShieldedWallet,
  useShieldedWriteContract,
  useSignedReadContract,
  invalidHook,
  chains,
]

export type {
  UseShieldedContractConfig,
  UseShieldedWriteContractConfig,
  UseSignedReadContractConfig,
}
