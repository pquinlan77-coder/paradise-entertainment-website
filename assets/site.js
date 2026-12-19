(() => {
  const cfg = window.PARADISE_SITE_CONFIG || {};
  const yr = document.querySelector('[data-year]');
  if (yr) yr.textContent = new Date().getFullYear();
  for (const el of document.querySelectorAll('[data-contact-slot]')) {
    if (cfg.contactEmail && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cfg.contactEmail)) {
      const a = document.createElement('a');
      a.className = 'email-link';
      a.href = 'mailto:' + cfg.contactEmail;
      a.textContent = cfg.contactEmail;
      el.replaceChildren(a);
    }
  }
})();

// Website analytics only. No Migraine SITREP app health records are transferred.
(() => {
  const measurementId = 'G-P6QC5HZ7N5';
  const consentKey = 'paradise_website_analytics_consent_v1';
  let consent;
  try { consent = localStorage.getItem(consentKey); } catch (_) { consent = null; }
  let initialized = false;
  function enableAnalytics() {
    if (initialized) return;
    initialized = true;
    window.dataLayer = window.dataLayer || [];
    window.gtag = function () { window.dataLayer.push(arguments); };
    window.gtag('js', new Date());
    window.gtag('config', measurementId, { allow_google_signals: false, allow_ad_personalization_signals: false });
    if (window.location.pathname.replace(/\\/+$/, '') === '/sitrep/atm') {
      window.gtag('event', 'atm_landing_view', { campaign_name: 'ATM_Organic' });
    }
    const script = document.createElement('script');
    script.async = true;
    script.src = 'https://www.googletagmanager.com/gtag/js?id=' + encodeURIComponent(measurementId);
    document.head.appendChild(script);
    document.addEventListener('click', (event) => {
      const a = event.target.closest('a[href]');
      if (!a) return;
      let u;
      try { u = new URL(a.href, window.location.href); } catch (_) { return; }
      if (window.location.pathname.startsWith('/sitrep/atm') && (u.hostname === 'www.facebook.com' || u.hostname === 'facebook.com') && typeof window.gtag === 'function') {
        window.gtag('event', 'atm_facebook_click', { campaign_name: 'ATM_Organic' });
      }
      if (u.hostname === 'apps.apple.com' && typeof window.gtag === 'function') {
        window.gtag('event', 'app_store_click', { link_url: u.origin + u.pathname, app_name: 'Migraine SITREP', campaign_name: window.location.pathname.startsWith('/sitrep/atm') ? 'ATM_Organic' : 'website' });
      }
    });
  }
  if (consent === 'granted') { enableAnalytics(); return; }
  if (consent === 'denied') return;

  const panel = document.createElement('div');
  panel.setAttribute('role', 'region');
  panel.setAttribute('aria-label', 'Website analytics choice');
  panel.style.cssText = 'position:fixed;z-index:10000;bottom:16px;left:16px;right:16px;max-width:760px;margin:0 auto;background:#101f2b;color:#fff;padding:18px 20px;border-radius:12px;box-shadow:0 6px 28px #0005;font:15px/1.5 system-ui,sans-serif';
  const message = document.createElement('p');
  message.style.cssText = 'margin:0 0 12px';
  message.textContent = 'This website uses optional Google Analytics to understand visits and marketing links. No migraine records from the app are collected.';
  const link = document.createElement('a');
  link.href = '/privacy.html';
  link.textContent = ' Privacy details';
  link.style.cssText = 'color:#e7c381;text-decoration:underline';
  message.appendChild(link);
  const buttons = document.createElement('div');
  buttons.style.cssText = 'display:flex;gap:10px;flex-wrap:wrap';
  function button(label, value) {
    const el = document.createElement('button');
    el.type = 'button';
    el.textContent = label;
    el.style.cssText = 'border:1px solid #e7c381;background:' + (value === 'granted' ? '#e7c381;color:#101f2b' : 'transparent;color:#fff') + ';border-radius:7px;padding:8px 14px;cursor:pointer;font:inherit';
    el.addEventListener('click', () => {
      try { localStorage.setItem(consentKey, value); } catch (_) {}
      panel.remove();
      if (value === 'granted') enableAnalytics();
    });
    return el;
  }
  buttons.appendChild(button('Allow analytics', 'granted'));
  buttons.appendChild(button('Decline', 'denied'));
  panel.appendChild(message);
  panel.appendChild(buttons);
  document.body.appendChild(panel);
})();
