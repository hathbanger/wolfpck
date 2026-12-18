import { parentPort, workerData } from 'node:worker_threads'
import { publish } from './backup.ts'

const { root, destination, at, keep } = workerData as { root: string; destination: string; at: number; keep: number }
parentPort!.postMessage(publish(root, destination, at, keep))
