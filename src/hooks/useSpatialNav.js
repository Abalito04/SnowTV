import { useEffect, useRef } from 'react';

const HORIZONTAL_ROW_SELECTOR =
  '.shelf-row, .navbar-links, .mobile-nav-pills, .hero-buttons, .hub-split-row, .category-chips, .season-tabs, .controls-row, .player-topbar, .av-tool-group';

let activeTvElement = null;
// En Smart TV (Android TV no tiene pantalla táctil coarse) activamos el resaltado visual desde el segundo 0
let tvNavigationMode =
  typeof window !== 'undefined' &&
  (Boolean(window.Capacitor?.isNativePlatform?.()) || !window.matchMedia?.('(pointer: coarse)')?.matches);

function clearAllTvFocusClasses() {
  document.querySelectorAll('.tv-focused').forEach((node) => node.classList.remove('tv-focused'));
}

function isElementVisible(el) {
  if (!el || el.disabled) return false;
  const style = window.getComputedStyle(el);
  if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) {
    return false;
  }
  const rect = el.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

function getActiveScopeRoot() {
  const popovers = Array.from(document.querySelectorAll('.av-popover')).filter(isElementVisible);
  if (popovers.length > 0) return popovers[popovers.length - 1];

  const modals = Array.from(document.querySelectorAll('.modal-panel')).filter(isElementVisible);
  if (modals.length > 0) return modals[modals.length - 1];

  const player = document.querySelector('.player-fullscreen');
  if (player && isElementVisible(player)) return player;

  return document.body;
}

function getFocusableCandidates(scopeRoot) {
  return Array.from(scopeRoot.querySelectorAll('[data-tv-focus="true"]')).filter(isElementVisible);
}

/**
 * Desplaza de forma instantánea (sin animaciones smooth que traban WebView en Smart TV)
 * tanto filas horizontales (.shelf-row) como contenedores verticales (.modal-panel, window).
 */
export function keepElementInViewFast(el) {
  if (!el) return;

  // 1. Centrar horizontalmente si está dentro de un carrusel horizontal (.shelf-row, .season-tabs, etc.)
  const hRow = el.closest('.shelf-row, .season-tabs, .mobile-nav-pills, .navbar-links');
  if (hRow && hRow.scrollWidth > hRow.clientWidth + 4) {
    const rowRect = hRow.getBoundingClientRect();
    const elRect = el.getBoundingClientRect();
    const currentScroll = hRow.scrollLeft;
    const elCenterInRow = elRect.left - rowRect.left + currentScroll + elRect.width / 2;
    const targetScrollLeft = Math.max(0, elCenterInRow - hRow.clientWidth / 2);
    if (Math.abs(hRow.scrollLeft - targetScrollLeft) > 4) {
      hRow.scrollLeft = targetScrollLeft;
    }
  }

  // 2. Asegurar visibilidad vertical dentro de modal/popover o en la ventana principal
  const vContainer = el.closest('.av-popover, .modal-panel');
  if (vContainer) {
    const cRect = vContainer.getBoundingClientRect();
    const eRect = el.getBoundingClientRect();
    const pad = 28;
    if (eRect.top < cRect.top + pad) {
      vContainer.scrollTop -= cRect.top + pad - eRect.top;
    } else if (eRect.bottom > cRect.bottom - pad) {
      vContainer.scrollTop += eRect.bottom - (cRect.bottom - pad);
    }
  } else if (!el.closest('.netflix-navbar, .player-fullscreen')) {
    const eRect = el.getBoundingClientRect();
    const topMargin = 104; // Espacio para la navbar fija
    const bottomMargin = 48;
    if (eRect.top < topMargin) {
      window.scrollBy(0, eRect.top - topMargin);
    } else if (eRect.bottom > window.innerHeight - bottomMargin) {
      window.scrollBy(0, eRect.bottom - (window.innerHeight - bottomMargin));
    }
  }
}

export function focusElementClean(el, forceHighlight = false) {
  if (!el) return false;
  activeTvElement = el;
  clearAllTvFocusClasses();
  if (tvNavigationMode || forceHighlight) {
    el.classList.add('tv-focused');
  }
  keepElementInViewFast(el);
  try {
    el.focus({ preventScroll: true });
  } catch {
    el.focus();
  }
  return true;
}

export function focusDefaultInScope(scopeRoot = getActiveScopeRoot(), forceHighlight = false) {
  if (!scopeRoot) return false;
  const preferred =
    scopeRoot.querySelector('[data-tv-autofocus="true"]') ||
    scopeRoot.querySelector('.av-track-item.selected[data-tv-focus="true"]');

  if (preferred && isElementVisible(preferred)) {
    return focusElementClean(preferred, forceHighlight);
  }

  const candidates = getFocusableCandidates(scopeRoot);
  if (candidates.length > 0) {
    return focusElementClean(candidates[0], forceHighlight);
  }
  return false;
}

function getOverlapLength(aStart, aEnd, bStart, bEnd) {
  return Math.max(0, Math.min(aEnd, bEnd) - Math.max(aStart, bStart));
}

function isHorizontallyVisibleInRow(el) {
  const shelf = el.closest('.shelf-row');
  if (!shelf) return true;
  const sRect = shelf.getBoundingClientRect();
  const eRect = el.getBoundingClientRect();
  return eRect.right > sRect.left + 16 && eRect.left < sRect.right - 16;
}

function findNextFocusable(active, dir, scopeRoot) {
  const candidates = getFocusableCandidates(scopeRoot);
  if (candidates.length === 0) return null;

  const activeRow = active.closest(HORIZONTAL_ROW_SELECTOR);

  // 1. Movimiento Izquierda / Derecha estricto dentro de filas horizontales (como Netflix TV)
  if (activeRow && (dir === 'ArrowLeft' || dir === 'ArrowRight')) {
    const rowItems = Array.from(activeRow.querySelectorAll('[data-tv-focus="true"]')).filter(
      isElementVisible
    );
    const idx = rowItems.indexOf(active);
    if (idx !== -1) {
      const nextIdx = dir === 'ArrowRight' ? idx + 1 : idx - 1;
      if (nextIdx >= 0 && nextIdx < rowItems.length) {
        return rowItems[nextIdx];
      }
      // En carruseles (.shelf-row) y barras del reproductor (.controls-row, .player-topbar), llegar al tope no salta a otra fila
      if (
        activeRow.classList.contains('shelf-row') ||
        activeRow.classList.contains('controls-row') ||
        activeRow.classList.contains('player-topbar')
      ) {
        return null;
      }
    }
  }

  const cur = active.getBoundingClientRect();
  const cx = cur.left + cur.width / 2;
  const cy = cur.top + cur.height / 2;

  let best = null;
  let bestScore = Infinity;

  for (const el of candidates) {
    if (el === active) continue;

    // Al subir o bajar, nunca elegir otro ítem de la MISMA fila horizontal
    if (activeRow && (dir === 'ArrowUp' || dir === 'ArrowDown') && activeRow.contains(el)) {
      continue;
    }

    // Al subir o bajar hacia un carrusel horizontal (.shelf-row), ignorar tarjetas desplazadas fuera de pantalla
    if ((dir === 'ArrowUp' || dir === 'ArrowDown') && !isHorizontallyVisibleInRow(el)) {
      continue;
    }

    const rect = el.getBoundingClientRect();
    const tx = rect.left + rect.width / 2;
    const ty = rect.top + rect.height / 2;

    let primaryDist = 0;
    let crossDist = 0;
    let overlapRatio = 0;

    const inSameAvColumns =
      Boolean(active.closest('.av-columns')) &&
      active.closest('.av-columns') === el.closest('.av-columns');

    if (dir === 'ArrowRight') {
      if (tx <= cx + 6) continue;
      const vOverlap = getOverlapLength(cur.top, cur.bottom, rect.top, rect.bottom);
      overlapRatio = vOverlap / Math.max(1, Math.min(cur.height, rect.height));
      // Si está en una fila muy distinta verticalmente (salvo cambio de columna Audio <-> Subtítulos), evitar saltos diagonales
      if (
        !inSameAvColumns &&
        overlapRatio === 0 &&
        Math.abs(ty - cy) > Math.max(cur.height, rect.height) * 1.35
      ) {
        continue;
      }
      primaryDist = Math.max(0, rect.left - cur.right);
      crossDist = Math.abs(ty - cy);
    } else if (dir === 'ArrowLeft') {
      if (tx >= cx - 6) continue;
      const vOverlap = getOverlapLength(cur.top, cur.bottom, rect.top, rect.bottom);
      overlapRatio = vOverlap / Math.max(1, Math.min(cur.height, rect.height));
      if (
        !inSameAvColumns &&
        overlapRatio === 0 &&
        Math.abs(ty - cy) > Math.max(cur.height, rect.height) * 1.35
      ) {
        continue;
      }
      primaryDist = Math.max(0, cur.left - rect.right);
      crossDist = Math.abs(ty - cy);
    } else if (dir === 'ArrowDown') {
      if (ty <= cy + 8 || rect.top < cur.top + 8) continue;
      const hOverlap = getOverlapLength(cur.left, cur.right, rect.left, rect.right);
      overlapRatio = hOverlap / Math.max(1, Math.min(cur.width, rect.width));
      primaryDist = Math.max(0, rect.top - cur.bottom);
      crossDist = overlapRatio > 0.15 ? Math.abs(tx - cx) * 0.25 : Math.abs(tx - cx);
    } else if (dir === 'ArrowUp') {
      if (ty >= cy - 8 || rect.bottom > cur.bottom - 8) continue;
      const hOverlap = getOverlapLength(cur.left, cur.right, rect.left, rect.right);
      overlapRatio = hOverlap / Math.max(1, Math.min(cur.width, rect.width));
      primaryDist = Math.max(0, cur.top - rect.bottom);
      crossDist = overlapRatio > 0.15 ? Math.abs(tx - cx) * 0.25 : Math.abs(tx - cx);
    } else {
      continue;
    }

    const crossWeight = dir === 'ArrowLeft' || dir === 'ArrowRight' ? 3.5 : 0.85;
    const overlapBonus = overlapRatio * 45;
    const score = primaryDist * 2.2 + crossDist * crossWeight - overlapBonus;

    if (score < bestScore) {
      bestScore = score;
      best = el;
    }
  }

  return best;
}

/**
 * Navegación espacial D-Pad optimizada para Smart TV (Android TV / Google TV) y teclado.
 * - Atrapa automáticamente el foco dentro de Modales (.modal-panel) y Popovers (.av-popover).
 * - Auto-enfoca el botón principal al abrir una ficha y restaura el foco a la tarjeta anterior al cerrar.
 * - Scroll instantáneo sin lag (60 FPS en WebView de TV).
 */
export function useSpatialNav({ onBack, disabled = false, customKeyHandler } = {}) {
  const onBackRef = useRef(onBack);
  const customKeyHandlerRef = useRef(customKeyHandler);
  onBackRef.current = onBack;
  customKeyHandlerRef.current = customKeyHandler;

  useEffect(() => {
    if (disabled) return;

    let currentScope = getActiveScopeRoot();
    const restoreStack = [];

    // Observar apertura/cierre de Modales y Popovers para mover y restaurar el foco automáticamente en TV
    const syncScopeFocus = () => {
      const nextScope = getActiveScopeRoot();
      if (nextScope === currentScope) return;

      const isDeeper =
        nextScope !== document.body &&
        (currentScope === document.body || currentScope.contains(nextScope));

      if (isDeeper) {
        if (document.activeElement && document.activeElement !== document.body) {
          restoreStack.push(document.activeElement);
        }
        currentScope = nextScope;
        requestAnimationFrame(() => {
          focusDefaultInScope(nextScope);
        });
      } else {
        currentScope = nextScope;
        const prevEl = restoreStack.pop();
        requestAnimationFrame(() => {
          if (prevEl && nextScope.contains(prevEl) && isElementVisible(prevEl)) {
            focusElementClean(prevEl);
          } else {
            focusDefaultInScope(nextScope);
          }
        });
      }
    };

    const observer = new MutationObserver(() => {
      syncScopeFocus();
    });
    observer.observe(document.body, { childList: true, subtree: true });

    const onMouseMove = (e) => {
      if (Math.abs(e.movementX || 0) > 2 || Math.abs(e.movementY || 0) > 2) {
        if (tvNavigationMode) {
          tvNavigationMode = false;
          clearAllTvFocusClasses();
        }
      }
    };

    const handleKeyDown = (e) => {
      const navKeys = ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Enter', 'Select'];
      if (navKeys.includes(e.key) || e.keyCode === 23 || e.keyCode === 66) {
        tvNavigationMode = true;
      }

      if (customKeyHandlerRef.current) {
        const consumed = customKeyHandlerRef.current(e);
        if (consumed) return;
      }

      const scopeRoot = getActiveScopeRoot();
      const active = document.activeElement;
      const isTextInput =
        active &&
        ((active.tagName === 'INPUT' && active.type !== 'range' && active.type !== 'button') ||
          active.tagName === 'TEXTAREA' ||
          active.isContentEditable);

      const isRangeInput = active && active.tagName === 'INPUT' && active.type === 'range';

      const isBackKey =
        e.key === 'Escape' ||
        e.key === 'GoBack' ||
        e.key === 'BrowserBack' ||
        e.keyCode === 4 ||
        (e.key === 'Backspace' && !isTextInput);

      if (isBackKey) {
        if (isTextInput) {
          active.blur();
          e.preventDefault();
          return;
        }
        if (onBackRef.current) {
          const handled = onBackRef.current();
          if (handled) {
            e.preventDefault();
            e.stopPropagation();
            return;
          }
        }
      }

      if (isTextInput) {
        if (e.key === 'ArrowDown' || e.key === 'Enter') {
          e.preventDefault();
          active.blur();
          const next = findNextFocusable(active, 'ArrowDown', scopeRoot);
          if (next) focusElementClean(next, true);
        }
        return;
      }

      // Resolver elemento enfocado real dentro del modal/pantalla activa (incluso si Android WebView dejó document.activeElement en body)
      const currentFocused =
        active && active !== document.body && scopeRoot.contains(active) && isElementVisible(active)
          ? active
          : activeTvElement && scopeRoot.contains(activeTvElement) && isElementVisible(activeTvElement)
          ? activeTvElement
          : null;

      // Botón OK / Enter / DPAD_CENTER del control remoto:
      // Si Android WebView dejó el foco nativo en document.body ("en el aire"), accionar directo el botón marcado (ej. "Ver Película")!
      const isConfirmKey =
        e.key === 'Enter' || e.key === 'Select' || e.keyCode === 23 || e.keyCode === 66;

      if (isConfirmKey) {
        const nativeAlreadyOnButton =
          active &&
          active === currentFocused &&
          e.key === 'Enter' &&
          e.keyCode !== 23;

        if (!nativeAlreadyOnButton) {
          const targetBtn =
            currentFocused ||
            scopeRoot.querySelector('[data-tv-autofocus="true"]') ||
            getFocusableCandidates(scopeRoot)[0];

          if (targetBtn && isElementVisible(targetBtn) && typeof targetBtn.click === 'function') {
            e.preventDefault();
            e.stopPropagation();
            focusElementClean(targetBtn, true);
            targetBtn.click();
            return;
          }
        }
      }

      const dirs = ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'];
      if (!dirs.includes(e.key)) return;

      if (isRangeInput && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
        return;
      }

      e.preventDefault();
      e.stopPropagation();

      // Si no había referencia previa dentro del modal, arrancar desde el botón principal ("Ver Película") y moverse desde ahí!
      const originEl =
        currentFocused ||
        scopeRoot.querySelector('[data-tv-autofocus="true"]');

      if (!originEl || !isElementVisible(originEl)) {
        focusDefaultInScope(scopeRoot, true);
        return;
      }

      const next = findNextFocusable(originEl, e.key, scopeRoot);
      if (next) {
        focusElementClean(next, true);
      } else {
        focusElementClean(originEl, true);
      }
    };

    window.addEventListener('mousemove', onMouseMove, { passive: true });
    window.addEventListener('keydown', handleKeyDown, { capture: true });
    return () => {
      observer.disconnect();
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('keydown', handleKeyDown, { capture: true });
    };
  }, [disabled]);
}
