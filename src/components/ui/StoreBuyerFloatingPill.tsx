import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { getBuyerState, isBuyerRunning, stopBatchBuy, subscribeBuyerState } from '@/lib/features/store-buyer'
import '@/styles/StoreAssistantModal.css'

export interface StoreBuyerFloatingPillProps {
  /** 当扫货弹窗本身处于打开且可见状态时隐藏悬浮条，避免重复 */
  hidden: boolean
  onOpenDetails: () => void
}

export function StoreBuyerFloatingPill({ hidden, onOpenDetails }: StoreBuyerFloatingPillProps) {
  const [buyer, setBuyer] = useState(() => getBuyerState())

  useEffect(() => {
    return subscribeBuyerState(setBuyer)
  }, [])

  if (hidden || !isBuyerRunning()) return null

  const root = document.body ?? document.documentElement
  if (!root) return null

  return createPortal(
    <div className="sona-store-floating-pill">
      <span>
        {buyer.status === 'stopping' ? '🛑 停止中' : '🛍️ 扫货中'} {buyer.completed}/{buyer.total}
      </span>
      <button type="button" className="sona-store-floating-btn" onClick={onOpenDetails}>
        查看
      </button>
      <button
        type="button"
        className="sona-store-floating-btn sona-store-floating-btn--stop"
        onClick={stopBatchBuy}
        disabled={buyer.status === 'stopping'}
      >
        停止
      </button>
    </div>,
    root,
  )
}
