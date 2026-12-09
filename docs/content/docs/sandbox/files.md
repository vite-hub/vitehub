---
title: Sandbox files
description: Read and write text, bytes, and streams in a Sandbox, list folders, move and copy files, and keep files with resume and snapshots.
navigation.title: Files
navigation.order: 4
icon: i-lucide-files
---

`sandbox.fs` has the file grammar that Workspace shares. Each method returns `[error, data]`. A relative path starts at the working folder of the Sandbox. A path that does not exist returns `SANDBOX_FILE_NOT_FOUND`, and a failed driver returns `SANDBOX_FILE_FAILED`.

`sandbox.open()` returns the driver session in a tuple. Hosts such as Workspace Sessions use this session directly. The session's `fs` methods do not return tuples: `readFile()` returns bytes or `null` if the file is absent, and errors reject the promise.

| Method | Returns |
| --- | --- |
| `readFile(path, { encoding? })` | A string, bytes, or a stream. See [Read a file](#read-a-file). |
| `writeFile(path, data, { recursive? })` | Nothing. `data` is a string, bytes, or a stream. |
| `appendFile(path, data, { recursive? })` | Nothing. |
| `stat(path)` | `{ path, size, type }`, with `type` of `file`, `directory`, or `symlink`. |
| `exists(path)` | `true` or `false`. |
| `list(path, { recursive? })` | An array of `{ name, path, type }`. |
| `mkdir(path, { recursive? })` | Nothing. |
| `rm(path, { force?, recursive? })` | Nothing. |
| `rename(from, to)` | Nothing. Needs `capabilities.rename`. |
| `copyFile(from, to)` | Nothing. |

## Read a file

`encoding` picks the form of the contents: `'utf8'` is the default and returns a string, `'binary'` returns a `Uint8Array`, and `'stream'` returns a `ReadableStream<Uint8Array>`.

```ts [server/utils/read-report.ts]
import { useSandbox } from 'vite-hub/sandbox'

export async function readReport(id: string) {
  const sandbox = useSandbox(id)
  try {
    const [error, text] = await sandbox.fs.readFile('report.json')
    if (error) throw error
    const [binaryError, bytes] = await sandbox.fs.readFile('report.png', { encoding: 'binary' })
    if (binaryError) throw binaryError
    return { report: JSON.parse(text), image: bytes.byteLength }
  }
  finally {
    await sandbox.close()
  }
}
```

## Write a file

`writeFile()` takes text, bytes, or a stream. Set `recursive: true` to create the missing parent folders.

```ts [server/utils/upload.ts]
import { useSandbox } from 'vite-hub/sandbox'

export async function upload(id: string, body: ReadableStream<Uint8Array>) {
  const sandbox = useSandbox(id)
  try {
    const [textError] = await sandbox.fs.writeFile('src/index.ts', 'export default 1', { recursive: true })
    if (textError) throw textError
    const [streamError] = await sandbox.fs.writeFile('data/upload.bin', body, { recursive: true })
    if (streamError) throw streamError
  }
  finally {
    await sandbox.close()
  }
}
```

## Stream a large file

A stream moves a file in chunks, so a file larger than a request body or a file you do not want in memory still works. Pass a stream to `writeFile()`, and read with `{ encoding: 'stream' }`:

```ts [server/utils/copy-out.ts]
import { useSandbox } from 'vite-hub/sandbox'

export async function copyOut(id: string): Promise<Response> {
  const sandbox = useSandbox(id)
  const [error, stream] = await sandbox.fs.readFile('out/archive.tar', { encoding: 'stream' })
  if (error) {
    await sandbox.close()
    throw error
  }
  const reader = stream.getReader()
  return new Response(new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const chunk = await reader.read()
        if (chunk.done) {
          controller.close()
          await sandbox.close()
        }
        else {
          controller.enqueue(chunk.value)
        }
      }
      catch (cause) {
        controller.error(cause)
        await sandbox.close()
      }
    },
    async cancel(reason) {
      try {
        await reader.cancel(reason)
      }
      finally {
        await sandbox.close()
      }
    },
  }))
}
```

The Sandbox stays open until the response ends, fails, or is cancelled. Then the stream closes it.

A stream read pulls 384 KiB at a time with `dd` and `base64`, so the image of the Sandbox needs `sh`, `dd`, and `base64`. A stream write runs `base64 -d` in a process that reads its input, so it needs `capabilities.spawn`. A driver without it returns `SANDBOX_OPERATION_UNSUPPORTED` for the stream form only. Text and bytes work on every driver.

## List and move files

```ts [server/utils/tidy.ts]
import { useSandbox } from 'vite-hub/sandbox'

export async function tidy(id: string) {
  const sandbox = useSandbox(id)
  try {
    const [error, entries] = await sandbox.fs.list('.', { recursive: true })
    if (error) throw error
    const logs = entries.filter(entry => entry.type === 'file' && entry.name.endsWith('.log'))
    for (const log of logs) await sandbox.fs.rm(log.path, { force: true })
    await sandbox.fs.rename('dist', 'release')
    return logs.length
  }
  finally {
    await sandbox.close()
  }
}
```

## Keep files

A Sandbox without an id is deleted when it closes. Give it an id on a driver with `capabilities.resume`, and `close()` keeps it:

```ts [server/utils/keep-notes.ts]
import { useSandbox } from 'vite-hub/sandbox'

export async function keepNotes() {
  const first = useSandbox('review-985', { driver: 'vercel' })
  await first.fs.writeFile('notes.txt', 'step 1 done')
  await first.close()

  const again = useSandbox('review-985', { driver: 'vercel' })
  const [error, notes] = await again.fs.readFile('notes.txt')
  await again.destroy()
  if (error) throw error
  return notes
}
```

`destroy()` deletes the Sandbox and its files. Vercel and Cloudflare support `resume`. A Cloudflare Container that sleeps after `sleepAfter` starts again with no files. [Hosts](/docs/sandbox/hosts#capabilities) shows the other drivers.

### Snapshots

`snapshot()` saves the files of a Sandbox and returns `{ id }`. The Sandbox stops. Start a new Sandbox from it with the `snapshot` option. Only Vercel supports it.

```ts [server/utils/snapshot.ts]
import { useSandbox } from 'vite-hub/sandbox'

export async function warmUp() {
  const base = useSandbox('base', { driver: 'vercel' })
  try {
    const [installError] = await base.exec('pnpm', ['install'])
    if (installError) throw installError
    const [error, snapshot] = await base.snapshot({ expiration: '7d' })
    if (error) throw error

    const copy = useSandbox(undefined, { driver: 'vercel', snapshot: snapshot.id })
    try {
      return await copy.exec('pnpm', ['test'])
    }
    finally {
      await copy.close()
    }
  }
  finally {
    await base.close()
  }
}
```

`expiration` deletes the snapshot after that time. A driver without the capability returns `SANDBOX_OPERATION_UNSUPPORTED` for `snapshot()` and for the `snapshot` option.
