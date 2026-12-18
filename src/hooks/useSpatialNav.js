import { useEffect } from 'react';

/**
 * Navegación espacial D-Pad para controles remotos de Smart TV y flechas del teclado.
 * Permite moverse con ArrowUp, ArrowDown, ArrowLeft, ArrowRight entre cualquier elemento
 * con `data-tv-focus="true"` y volver atrás con Escape / Backspace.
 */
export function useSpatialNav({ onBack, disabled = false } = {}) {
  useEffect(() => {
    if (disabled) return;

    const handleKeyDown = (e) => {
      const active = document.activeElement;
      const isInput =
        active &&
        (active.tagName === 'INPUT' ||
          active.tagName === 'TEXTAREA' ||
          active.tagName === 'SELECT' ||
          active.isContentEditable);

      if (e.key === 'Escape' || (e.key === 'Backspace' && !isInput)) {
        if (onBack) {
          const handled = onBack();
          if (handled) {
            e.preventDefault();
            return;
          }
        }
      }

      // Si el usuario está escribiendo en un buscador o formulario, solo salir con ArrowDown/Escape
      if (isInput) {
        if (e.key === 'Escape') {
          active.blur();
        }
        return;
      }

      const dirs = ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'];
      if (!dirs.includes(e.key)) return;

      const candidates = Array.from(document.querySelectorAll('[data-tv-focus="true"]')).filter(
        (el) => !el.disabled && el.offsetParent !== null
      );

      if (candidates.length === 0) return;

      // Si todavía no hay ningún elemento enfocado, enfocar el primero visible
      if (!active || !candidates.includes(active)) {
        e.preventDefault();
        candidates[0].focus({ preventScroll: false });
        return;
      }

      const currentRect = active.getBoundingClientRect();
      const cx = currentRect.left + currentRect.width / 2;
      const cy = currentRect.top + currentRect.height / 2;

      let bestCandidate = null;
      let bestScore = Infinity;

      for (const el of candidates) {
        if (el === active) continue;
        const rect = el.getBoundingClientRect();
        if (rect.width === 0 && rect.height === 0) continue;

        const tx = rect.left + rect.width / 2;
        const ty = rect.top + rect.height / 2;
        const dx = tx - cx;
        const dy = ty - cy;

        let isValidDirection = false;
        let primaryDist = 0;
        let perpDist = 0;

        if (e.key === 'ArrowRight' && dx > 12) {
          isValidDirection = true;
          primaryDist = dx;
          perpDist = Math.abs(dy);
        } else if (e.key === 'ArrowLeft' && dx < -12) {
          isValidDirection = true;
          primaryDist = -dx;
          perpDist = Math.abs(dy);
        } else if (e.key === 'ArrowDown' && dy > 12) {
          isValidDirection = true;
          primaryDist = dy;
          perpDist = Math.abs(dx);
        } else if (e.key === 'ArrowUp' && dy < -12) {
          isValidDirection = true;
          primaryDist = -dy;
          perpDist = Math.abs(dx);
        }

        if (!isValidDirection) continue;

        // Penalizamos desviación perpendicular para mantener movimiento natural en filas/columnas de TV
        const perpWeight = e.key === 'ArrowLeft' || e.key === 'ArrowRight' ? 3.2 : 1.6;
        const score = primaryDist + perpDist * perpWeight;

        if (score < bestScore) {
          bestScore = score;
          bestCandidate = el;
        }
      }

      if (bestCandidate) {
        e.preventDefault();
        bestCandidate.focus({ preventScroll: true });
        bestCandidate.scrollIntoView({
          behavior: 'smooth',
          block: 'nearest',
          inline: 'nearest'
        });
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onBack, disabled]);
}
