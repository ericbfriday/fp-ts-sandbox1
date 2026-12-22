/**
 * Raw-socket probes of the PostgreSQL wire protocol, for 08P01 (protocol_violation):
 * the drivers never send a malformed message, so a server-sent 08P01 can only be
 * provoked from a client of our own. Probes arrive BEFORE authentication, so no SCRAM
 * is implemented. Every probe collects ALL messages the server sends (PG 16 answers an
 * unsupported protocol with a `v` NegotiateProtocolVersion FIRST and the ErrorResponse
 * after it) until an E/N arrives, the server closes, or 5 s pass. An invalid message
 * type AFTER startup is sent too - the expected outcome there is a silent close (the
 * backend reports it with COMMERROR, which is logged server-side and not sent), and the
 * probe records what actually happens.
 */
import net from "node:net"

/** Parse an ErrorResponse/NoticeResponse body: (int8 code, cstring value)*, NUL-terminated. */
export const parseMessageFields = (buffer) => {
  const fields = {}
  let i = 0
  while (i < buffer.length && buffer[i] !== 0) {
    const code = String.fromCharCode(buffer[i])
    i += 1
    let end = buffer.indexOf(0, i)
    if (end === -1) end = buffer.length
    fields[code] = buffer.subarray(i, end).toString("utf8")
    i = end + 1
  }
  return fields
}

const printable = (buffer) => buffer.toString("latin1").replace(/[^\x20-\x7e]/g, ".")

const probe = (host, port, write) =>
  new Promise((resolve) => {
    const socket = net.connect({ host, port })
    let pending = Buffer.alloc(0)
    const chunks = []
    const messages = []
    let settled = false

    // Wall-clock bound of 5 s for probes that wait (the negotiated-minor one does: the
    // server answers NegotiateProtocolVersion and then sits in authentication).
    const wall = setTimeout(() => finish({ responded: messages.length > 0, timedOut: true }), 5000)

    const finish = (result) => {
      if (settled) return
      settled = true
      clearTimeout(wall)
      socket.destroy()
      resolve({ ...result, messages, raw: printable(Buffer.concat(chunks)) })
    }

    const consume = () => {
      for (;;) {
        if (pending.length < 5) return
        const type = String.fromCharCode(pending[0])
        const bodyLength = pending.readInt32BE(1)
        if (pending.length < 1 + bodyLength) return
        const body = pending.subarray(5, 1 + bodyLength)
        messages.push({
          type,
          fields: type === "E" || type === "N" ? parseMessageFields(body) : undefined,
          raw: printable(body)
        })
        pending = pending.subarray(1 + bodyLength)
      }
    }

    socket.on("connect", () => {
      socket.write(write())
    })
    socket.on("data", (data) => {
      chunks.push(data)
      pending = Buffer.concat([pending, data])
      consume()
      if (messages.some((m) => m.type === "E" || m.type === "N")) {
        finish({ responded: true, closedByServer: false })
      }
    })
    socket.on("close", () => finish({ responded: messages.length > 0, closedByServer: true }))
    socket.on("error", (error) => finish({ responded: messages.length > 0, socketError: `${error.name}: ${error.message}` }))
  })

const startupPacket = (protocol, params) => {
  const body = Buffer.from(params + "\0")
  const length = 4 + 4 + body.length
  const head = Buffer.alloc(8)
  head.writeInt32BE(length, 0)
  head.writeInt32BE(protocol, 4)
  return Buffer.concat([head, body])
}

/** Startup packet whose length field is 3 (below the 4-byte minimum). */
export const probeStartupBadLength = (host, port) => probe(host, port, () => {
  const head = Buffer.alloc(4)
  head.writeInt32BE(3, 0)
  return head
})

/** Startup packet whose length field is 99999 (over MAX_STARTUP_PACKET_LENGTH = 10000). */
export const probeStartupHugeLength = (host, port) => probe(host, port, () => {
  const head = Buffer.alloc(4)
  head.writeInt32BE(99999, 0)
  return head
})

/** Startup packet with an unsupported protocol MAJOR version (4.0): FATAL 08P01 expected. */
export const probeStartupUnsupportedProtocol = (host, port) =>
  probe(host, port, () => startupPacket(0x0004_0000, "user\0postgres\0database\0capture\0"))

/**
 * Startup packet with an unknown protocol MINOR (3.2304 = 3.9): PG 16 does NOT reject it -
 * it answers NegotiateProtocolVersion (`v`) and continues into authentication.
 */
export const probeStartupNegotiatedMinor = (host, port) =>
  probe(host, port, () => startupPacket(0x0003_0900, "user\0postgres\0database\0capture\0"))

/** A valid startup, then an invalid frontend message type byte (0x7e) in the auth phase. */
export const probeInvalidMessageType = (host, port) => {
  const startup = startupPacket(196608, "user\0postgres\0database\0capture\0")
  const invalid = Buffer.from([0x7e, 0, 0, 0, 4])
  return probe(host, port, () => Buffer.concat([startup, invalid]))
}
