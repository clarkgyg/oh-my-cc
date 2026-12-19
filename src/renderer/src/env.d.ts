/// <reference types="vite/client" />

import type { OhMyCcApi } from '@shared/types'

declare global {
  interface Window {
    ohMyCc: OhMyCcApi
  }
}

export {}
