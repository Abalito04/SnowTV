import React, { useEffect, useState } from 'react';
import { Search, Tv, HardDrive, Snowflake, X } from 'lucide-react';

export default function Navbar({
  activeView,
  onSelectView,
  searchQuery,
  onSearchChange,
  onOpenLibraryTab
}) {
  const [scrolled, setScrolled] = useState(false);
  const [mobileSearchOpen, setMobileSearchOpen] = useState(false);

  useEffect(() => {
    const onScroll = () => {
      setScrolled(window.scrollY > 24);
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  const navLinks = [
    { id: 'home', label: 'Inicio' },
    { id: 'movies', label: 'Películas' },
    { id: 'series', label: 'Series' },
    { id: 'explore', label: 'Categorías' },
    { id: 'mylist', label: 'Mi Lista' }
  ];

  return (
    <header className={`netflix-navbar ${scrolled || mobileSearchOpen ? 'scrolled' : ''}`}>
      <div className="navbar-main-row">
        <div className="navbar-left">
          <button
            type="button"
            data-tv-focus="true"
            className="snow-brand"
            onClick={() => {
              onSelectView('home');
              onSearchChange('');
              setMobileSearchOpen(false);
            }}
          >
            <span className="snow-icon">
              <Snowflake size={19} strokeWidth={2.5} />
            </span>
            <span className="snow-wordmark">
              SNOW<span>TV</span>
            </span>
          </button>

          <nav className="navbar-links desktop-only-nav">
            {navLinks.map((item) => (
              <button
                key={item.id}
                type="button"
                data-tv-focus="true"
                className={`navbar-link ${activeView === item.id && !searchQuery ? 'active' : ''}`}
                onClick={() => {
                  onSelectView(item.id);
                  onSearchChange('');
                }}
              >
                {item.label}
              </button>
            ))}
          </nav>
        </div>

        <div className="navbar-right">
          <div className="search-box desktop-search">
            <Search size={16} color="#2dd4bf" />
            <input
              data-tv-focus="true"
              type="text"
              placeholder="Buscar títulos o géneros..."
              value={searchQuery}
              onChange={(e) => onSearchChange(e.target.value)}
            />
            {searchQuery && (
              <button
                type="button"
                className="clear-search-btn"
                onClick={() => onSearchChange('')}
              >
                <X size={14} />
              </button>
            )}
          </div>

          <button
            type="button"
            data-tv-focus="true"
            className="pill-btn mobile-search-toggle"
            onClick={() => setMobileSearchOpen((prev) => !prev)}
            title="Buscar"
          >
            {mobileSearchOpen ? <X size={17} /> : <Search size={17} color="#00f5d4" />}
          </button>

          <button
            type="button"
            data-tv-focus="true"
            className="pill-btn"
            onClick={() => onOpenLibraryTab('folders')}
            title="Administrar Disco E:\ y Biblioteca"
          >
            <HardDrive size={16} color="#00e5ff" />
            <span className="hide-mobile">Biblioteca</span>
          </button>

          <button
            type="button"
            data-tv-focus="true"
            className="pill-btn teal"
            onClick={() => onOpenLibraryTab('tv')}
            title="Conectar Smart TV"
          >
            <Tv size={16} />
            <span className="hide-mobile">Smart TV</span>
          </button>
        </div>
      </div>

      {/* Buscador desplegable en Celular */}
      {mobileSearchOpen && (
        <div className="mobile-search-bar">
          <Search size={16} color="#2dd4bf" />
          <input
            type="text"
            autoFocus
            placeholder="Buscar películas, series o categorías..."
            value={searchQuery}
            onChange={(e) => onSearchChange(e.target.value)}
          />
          {searchQuery && (
            <button
              type="button"
              className="clear-search-btn"
              onClick={() => onSearchChange('')}
            >
              <X size={15} />
            </button>
          )}
        </div>
      )}

      {/* Barra de pestañas deslizable en Celular (nunca se corta ni amontona) */}
      <nav className="mobile-nav-pills">
        {navLinks.map((item) => (
          <button
            key={`mob-${item.id}`}
            type="button"
            className={`mobile-nav-pill ${activeView === item.id && !searchQuery ? 'active' : ''}`}
            onClick={() => {
              onSelectView(item.id);
              onSearchChange('');
            }}
          >
            {item.label}
          </button>
        ))}
      </nav>
    </header>
  );
}
