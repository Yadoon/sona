import { Modal } from '@/components/ui/Modal'
import { SonaButton } from '@/components/ui/SonaButton'
import {
  canUseHotUpdate,
  getReleasePageUrl,
  skipUpdateVersion,
  triggerHotUpdate,
  type UpdateState,
} from '@/lib/update-checker'
import '@/styles/UpdateNotesModal.css'

export interface UpdatePromptModalProps {
  open: boolean
  updateState: UpdateState
  onDismiss: () => void
}

export function UpdatePromptModal({ open, updateState, onDismiss }: UpdatePromptModalProps) {
  const info = updateState.info
  if (!info) return null

  const hotUpdateAvailable = canUseHotUpdate(info.latestVersion) && updateState.hotUpdateStatus !== 'shell-too-old'
  const isDownloading = updateState.hotUpdateStatus === 'downloading'
  const isDownloaded = updateState.hotUpdateStatus === 'downloaded'

  const handleOpenRelease = () => {
    window.open(info.releaseUrl || getReleasePageUrl(), '_blank')
  }

  const handleSkip = () => {
    skipUpdateVersion(info.latestVersion)
    onDismiss()
  }

  return (
    <Modal open={open} onClose={onDismiss} width={520} height="auto">
      <div className="sona-update-notes-modal">
        <div className="sona-update-notes-header">
          <h2>发现 Sona 新版本 v{info.latestVersion}</h2>
          <p>
            v{info.currentVersion} → v{info.latestVersion}
            {hotUpdateAvailable ? ' · 确认后将下载热更新，重启客户端生效' : ' · 请前往 Release 下载新版'}
          </p>
        </div>

        <div className="sona-update-notes-body">
          <pre
            style={{
              margin: 0,
              whiteSpace: 'pre-wrap',
              wordBreak: 'break-word',
              fontFamily: 'inherit',
              fontSize: 12,
              lineHeight: 1.6,
              color: '#d8d0be',
            }}
          >
            {info.releaseBody}
          </pre>

          {isDownloaded && (
            <p style={{ margin: '12px 0 0', fontSize: 12, color: '#00d084', fontWeight: 600 }}>
              ✅ v{updateState.downloadedVersion || info.latestVersion} 已下载完成，按 Ctrl+Enter 重启客户端即可生效。
            </p>
          )}
          {updateState.hotUpdateError && (
            <p style={{ margin: '12px 0 0', fontSize: 12, color: '#ff6b81' }}>
              ⚠️ {updateState.hotUpdateError}
            </p>
          )}
        </div>

        <div className="sona-update-notes-footer" style={{ gap: 8 }}>
          {hotUpdateAvailable && !isDownloaded && (
            <SonaButton
              variant="primary"
              disabled={isDownloading}
              onClick={() => { void triggerHotUpdate() }}
            >
              {isDownloading ? '正在下载热更新...' : '确认热更新'}
            </SonaButton>
          )}
          {(!hotUpdateAvailable || updateState.hotUpdateStatus === 'error') && !isDownloaded && (
            <SonaButton variant={hotUpdateAvailable ? 'secondary' : 'primary'} onClick={handleOpenRelease}>
              前往 Release 下载
            </SonaButton>
          )}
          {!isDownloaded && (
            <SonaButton variant="secondary" disabled={isDownloading} onClick={handleSkip}>
              跳过此版本
            </SonaButton>
          )}
          <SonaButton variant={isDownloaded ? 'primary' : 'secondary'} onClick={onDismiss}>
            {isDownloaded ? '知道了' : '稍后再说'}
          </SonaButton>
        </div>
      </div>
    </Modal>
  )
}
