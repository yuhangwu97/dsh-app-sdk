// The standalone browser build runs under a CSP that forbids generated functions.
import { z } from 'zod'
z.config({ jitless: true })
