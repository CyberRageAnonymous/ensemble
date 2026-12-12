export * as App from "./app.js"

import { Context, Layer } from "effect"
import { makeGlobalNode } from "@opencode/util/effect/app-node"

export interface Info {
  readonly name: string
  readonly version: string
  readonly channel: string
}

export class Service extends Context.Service<Service, Info>()("@opencode/App") {}

export function make(input: Partial<Info> = {}): Info {
  return {
    name: input.name ?? "ensemble",
    version: input.version ?? "unknown",
    channel: input.channel ?? "unknown",
  }
}

export function useragent(app: Info) {
  // ensemble is a fork of opencode 2.5.1, and the Console gateway gates its config and free tier on the
  // reported client version. Report the upstream base this build tracks so the gateway treats the fork
  // like the client it is; ensemble's own release version stays in --version and update checks. The
  // name segment is the artifact name ("cli" in production), so it cannot key this.
  return `opencode/${app.channel}/2.5.1/${app.name}`
}

export const layer = (input?: Partial<Info>) => Layer.succeed(Service, make(input))

export const configured = (input?: Partial<Info>) =>
  makeGlobalNode({ service: Service, layer: layer(input), deps: [] })

export const node = configured()
