import type { VaultEntry } from '../../core/ipc'

function formatFileTime(ms: number): string {
  const date = new Date(ms)
  const two = (n: number): string => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())} ${two(date.getHours())}:${two(date.getMinutes())}:${two(date.getSeconds())}.${String(date.getMilliseconds()).padStart(3, '0')}`
}

export function FileTimes({ entry }: { entry: VaultEntry }): React.JSX.Element {
  return (
    <section className="file-times" aria-label="文件时间" data-path={entry.path}>
      <div className="file-times-path" title={entry.path}>
        {entry.path}
      </div>
      <dl>
        {(
          [
            ['创建时间', entry.ctime],
            ['修改时间', entry.mtime]
          ] as const
        ).map(([label, ms]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>
              <time aria-label={label} dateTime={new Date(ms).toISOString()} data-ms={ms}>
                {formatFileTime(ms)}
              </time>
            </dd>
          </div>
        ))}
      </dl>
    </section>
  )
}
