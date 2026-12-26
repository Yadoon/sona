import { useState, useEffect, useMemo } from 'react'
import '@/styles/App.css'
import { logger } from '.'
import { Modal } from '@/components/ui/Modal'
import { Sidebar, type SidebarItem } from '@/components/ui/Sidebar'
import { HomePage } from '@/components/pages/HomePage'
import { ToolsPage } from '@/components/pages/ToolsPage'
import { BeautifyPage } from '@/components/pages/BeautifyPage'
import { SettingsPage } from '@/components/pages/SettingsPage'
import { AboutPage } from '@/components/pages/AboutPage'
import { RewardsPage } from '@/components/pages/RewardsPage'
import { LootCraftPage } from '@/components/pages/LootCraftPage'
import { AnnualReportPage } from '@/components/pages/AnnualReportPage'
import { DebugPage } from '@/components/pages/DebugPage'
import { UpdatePage } from '@/components/pages/UpdatePage'
import { HomeIcon, GamepadIcon, PaletteIcon, SettingsIcon, InfoIcon, BugIcon, ZapIcon, GiftIcon, TrophyIcon, StoreIcon, UsersIcon, LootIcon } from '@/components/ui/icons'
import { StoreAssistantPage } from '@/components/ui/StoreAssistantModal'
import { SquadDamagePage } from '@/components/pages/SquadDamagePage'
import { StoreBuyerFloatingPill } from '@/components/ui/StoreBuyerFloatingPill'
import { UpdatePromptModal } from '@/components/ui/UpdatePromptModal'
import { onModalVisibilityChange, isModalVisible, openModal, closeModal } from '@/lib/modal'
import { lcu, type RewardsGrant } from '@/lib/lcu'
import { getDaojuSession, refreshDaojuFreeChest, subscribeDaojuSession } from '@/lib/features/store-buyer'
import { store } from '@/lib/store'
import { getUpdateState, onUpdateStateChange, type UpdateState } from '@/lib/update-checker'
import { useI18n } from '@/i18n'
import type { TranslationKey } from '@/i18n'

const baseSidebarItemConfigs: Array<Omit<SidebarItem, 'label'> & { labelKey: TranslationKey }> = [
  { id: 'home', icon: <HomeIcon />, labelKey: 'nav.home' },
  { id: 'annual', icon: <TrophyIcon />, labelKey: 'nav.annual' },
  { id: 'tools', icon: <GamepadIcon />, labelKey: 'nav.tools' },
  { id: 'rewards', icon: <GiftIcon />, labelKey: 'nav.rewards' },
  { id: 'loot', icon: <LootIcon />, labelKey: 'nav.loot' },
  { id: 'store', icon: <StoreIcon />, labelKey: 'nav.store' },
  { id: 'squad', icon: <UsersIcon />, labelKey: 'nav.squad' },
  { id: 'beautify', icon: <PaletteIcon />, labelKey: 'nav.beautify' },
  { id: 'settings', icon: <SettingsIcon />, labelKey: 'nav.settings' },
  { id: 'about', icon: <InfoIcon />, labelKey: 'nav.about' },
]

const debugSidebarItemConfig: Omit<SidebarItem, 'label'> & { labelKey: TranslationKey } = {
  id: 'debug', icon: <BugIcon />, labelKey: 'nav.debug',
}

const updateSidebarItemConfig: Omit<SidebarItem, 'label'> & { labelKey: TranslationKey } = {
  id: 'update', icon: <ZapIcon />, labelKey: 'nav.updateAvailable',
}

function PageContent({
  pageId,
  onOpenStoreAssistant,
}: {
  pageId: string
  onOpenStoreAssistant: () => void
}) {
  switch (pageId) {
    case 'update':
      return <UpdatePage />
    case 'home':
      return <HomePage />
    case 'annual':
      return <AnnualReportPage />
    case 'tools':
      return <ToolsPage />
    case 'rewards':
      return <RewardsPage onOpenStoreAssistant={onOpenStoreAssistant} />
    case 'loot':
      return <LootCraftPage />
    case 'store':
      return <StoreAssistantPage />
    case 'squad':
      return <SquadDamagePage />
    case 'beautify':
      return <BeautifyPage />
    case 'settings':
      return <SettingsPage />
    case 'about':
      return <AboutPage />
    case 'debug':
      return <DebugPage />
    default:
      return <HomePage />
  }
}

export function App() {
  const { t } = useI18n()
  const [visible, setVisible] = useState(isModalVisible())
  const [activePageId, setActivePageId] = useState(() => (getUpdateState().status === 'available' ? 'update' : 'home'))
  const [sidebarCollapsed, setSidebarCollapsed] = useState(store.get('sidebarCollapsed'))
  const [devMode, setDevMode] = useState(store.get('developerMode'))
  const [updateState, setUpdateState] = useState<UpdateState>(() => getUpdateState())
  const [promptOpen, setPromptOpen] = useState(false)
  const [dismissedPromptVersion, setDismissedPromptVersion] = useState('')
  const [pendingGrantsCount, setPendingGrantsCount] = useState(0)
  const [freeChestLeft, setFreeChestLeft] = useState(() => getDaojuSession().freeChestLeft ?? 0)

  useEffect(() => {
    return onModalVisibilityChange((v) => {
      const rootConnected = Boolean(document.getElementById('sona-root')?.isConnected)
      logger.debug('Modal visibility changed: %s (root in DOM: %s)', String(v), String(rootConnected))
      setVisible(v)
      if (v && getUpdateState().status === 'available') {
        setActivePageId('update')
      }
    })
  }, [])

  // 监听开发者模式变化
  useEffect(() => {
    return store.onChange('developerMode', (v) => {
      setDevMode(v)
      // 如果关闭开发者模式时正在调试页，切回主页
      if (!v && activePageId === 'debug') {
        setActivePageId('home')
      }
    })
  }, [activePageId])

  useEffect(() => {
    return onUpdateStateChange((state) => {
      setUpdateState(state)
      if (state.status !== 'available' && activePageId === 'update') {
        setActivePageId('home')
      }
      if (
        state.status === 'available'
        && state.info
        && state.hotUpdateStatus === 'idle'
        && dismissedPromptVersion !== state.info.latestVersion
      ) {
        setPromptOpen(true)
      }
      if (state.status !== 'available') {
        setPromptOpen(false)
      }
    })
  }, [activePageId, dismissedPromptVersion])

  // 监听待领取奖励数量（通行证 PENDING_SELECTION + 商城免费宝箱），用于侧边栏红点提醒
  useEffect(() => {
    lcu.getRewardGrants('PENDING_SELECTION')
      .then((grants) => {
        setPendingGrantsCount((grants ?? []).filter((g) => g.info.status === 'PENDING_SELECTION').length)
      })
      .catch(() => {})

    const unsubGrants = lcu.observe('/lol-rewards/v1/grants', (event) => {
      const data = event.data as RewardsGrant[] | null
      if (!Array.isArray(data)) return
      setPendingGrantsCount(data.filter((g) => g?.info?.status === 'PENDING_SELECTION').length)
    })

    const unsubDaoju = subscribeDaojuSession((s) => {
      setFreeChestLeft(s.freeChestLeft ?? 0)
    })

    // 启动后分阶段检测与 DOM 监听 #rpcs-login-helper2：确保刚进客户端无需先切去主页/商城也能自动拿齐大区和 Cookie
    let disposed = false
    const tryRefresh = () => {
      if (disposed) return
      const cur = getDaojuSession()
      if (cur.creds.areaId && cur.creds.roleId && cur.freeChestLeft !== null) {
        observer.disconnect()
        return
      }
      void refreshDaojuFreeChest()
    }

    const observer = new MutationObserver(() => {
      if (document.getElementById('rpcs-login-helper2')) {
        window.setTimeout(tryRefresh, 1000)
      }
    })
    observer.observe(document.documentElement, { childList: true, subtree: true })

    const retryTimers = [1500, 4000, 8000, 14000].map((ms) => window.setTimeout(tryRefresh, ms))

    return () => {
      disposed = true
      observer.disconnect()
      retryTimers.forEach((id) => window.clearTimeout(id))
      unsubGrants()
      unsubDaoju()
    }
  }, [])

  // 动态构建侧边栏项目
  const sidebarItems = useMemo(() => {
    const rewardBadge = pendingGrantsCount + (freeChestLeft > 0 ? 1 : 0)
    const makeItem = (item: Omit<SidebarItem, 'label'> & { labelKey: TranslationKey }): SidebarItem => ({
      id: item.id,
      icon: item.icon,
      label: t(item.labelKey),
      badge: item.id === 'rewards' && rewardBadge > 0 ? rewardBadge : undefined,
    })
    const baseItems = baseSidebarItemConfigs.map(makeItem)
    const items = updateState.status === 'available'
      ? [makeItem(updateSidebarItemConfig), ...baseItems]
      : baseItems
    return devMode ? [...items, makeItem(debugSidebarItemConfig)] : items
  }, [devMode, t, updateState.status, pendingGrantsCount, freeChestLeft])

  const handleClose = () => {
    closeModal()
    logger.info('Modal closed')
  }

  const handleToggleSidebar = () => {
    setSidebarCollapsed((v) => {
      const next = !v
      store.set('sidebarCollapsed', next)
      return next
    })
  }

  return (
    <>
      <Modal
        open={visible}
        onClose={handleClose}
        width={900}
        height={560}
      >
        <div className="sona-layout">
          <Sidebar
            items={sidebarItems}
            activeId={activePageId}
            onSelect={setActivePageId}
            collapsed={sidebarCollapsed}
            onToggle={handleToggleSidebar}
          />
          <div className="sona-content">
            <PageContent
              pageId={activePageId}
              onOpenStoreAssistant={() => setActivePageId('store')}
            />
          </div>
        </div>
      </Modal>
      <StoreBuyerFloatingPill
        hidden={visible && activePageId === 'store'}
        onOpenDetails={() => {
          openModal()
          setActivePageId('store')
        }}
      />
      <UpdatePromptModal
        open={promptOpen && Boolean(updateState.info) && !(visible && activePageId === 'update')}
        updateState={updateState}
        onDismiss={() => {
          setPromptOpen(false)
          if (updateState.info?.latestVersion) {
            setDismissedPromptVersion(updateState.info.latestVersion)
          }
        }}
      />
    </>
  )
}
