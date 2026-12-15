<script lang="ts">
  import { afterNavigate, beforeNavigate } from '$app/navigation';
  import { rememberScroll, scrollOnArrival } from '$lib/ui/scrollMemory';
  import { page } from '$app/stores';
  import { settings } from '$lib/stores/settings';
  import { lastBackupAt, backupFailed } from '$lib/stores/backup';
  let { children } = $props();

  // The pages scroll inside <main>, which the router knows nothing about: left alone, a page
  // opened from far down a long list starts scrolled as far down itself, even past its own end.
  // Going back keeps where the list was.
  let main = $state<HTMLElement>();
  let settling = 0;
  /** Ends a restore that is still waiting for its list, with the listeners it put on <main>. */
  let endRestore: () => void = () => {};
  beforeNavigate((navigation) => {
    if (main && navigation.from) rememberScroll(navigation.from.url.pathname, main.scrollTop);
  });
  afterNavigate((navigation) => {
    cancelAnimationFrame(settling);
    endRestore();
    if (!main || !navigation.to) return;
    const top = scrollOnArrival(navigation.to.url.pathname, navigation.type === 'popstate');
    main.scrollTo(0, 0);
    if (top === 0) return;
    // A list is read from the database after its page opens: wait for it to be long enough,
    // for a moment, and give up as soon as the person scrolls for themselves.
    const scroller = main;
    const handsOn = ['wheel', 'keydown', 'pointerdown'] as const;
    let frames = 0;
    let done = false;
    const finish = () => {
      done = true;
      for (const type of handsOn) scroller.removeEventListener(type, finish);
    };
    for (const type of handsOn) scroller.addEventListener(type, finish, { passive: true });
    endRestore = finish;
    const settle = () => {
      if (done) return;
      const furthest = scroller.scrollHeight - scroller.clientHeight;
      frames += 1;
      // Long enough now; or as long as it is going to get (the list may have lost rows since).
      if (furthest >= top || frames >= 120) {
        scroller.scrollTo(0, Math.min(top, furthest));
        finish();
        return;
      }
      settling = requestAnimationFrame(settle);
    };
    settling = requestAnimationFrame(settle);
  });
  const navGroups = [
    { id: 'invoices', label: 'Invoices', items: [
      { href: '/', label: 'New Invoice' },
      { href: '/history', label: 'History' },
    ] },
    { id: 'expenses', label: 'Expenses', items: [
      { href: '/expenses', label: 'New Expense Report' },
      { href: '/expense-history', label: 'History' },
    ] },
    { id: 'mileage', label: 'Car Mileage', items: [
      { href: '/mileage-reports', label: 'New Mileage Report' },
      { href: '/mileage-history', label: 'History' },
    ] },
    { id: 'reports', label: 'Reports', items: [
      { href: '/year-end', label: 'Year-End Report' },
    ] },
    { id: 'lists', label: 'Lists', items: [
      { href: '/clients', label: 'Clients' },
      { href: '/locations', label: 'Locations' },
      { href: '/approvers', label: 'Approvers' },
      { href: '/expense-types', label: 'Expense Types' },
    ] },
    { id: 'settings', label: 'Settings', items: [
      { href: '/settings', label: 'General' },
      { href: '/backups', label: 'Backups' },
    ] },
  ];
  const isActive = (href: string, path: string) => {
    if (href === '/') return path === '/';
    if (href === '/expense-history') return path.startsWith('/expense-history') || path.startsWith('/expense/');
    if (href === '/mileage-history') return path.startsWith('/mileage-history') || path.startsWith('/mileage-report/');
    return path.startsWith(href);
  };
</script>

<div class="shell">
  <nav aria-label="Primary navigation">
    <div class="nav-groups">
      {#each navGroups as group}
        <section class="nav-group">
          <h2 id={`nav-group-${group.id}`}>{group.label}</h2>
          <ul aria-labelledby={`nav-group-${group.id}`}>
            {#each group.items as item}
              <li>
                <a
                  href={item.href}
                  class:active={isActive(item.href, $page.url.pathname)}
                  aria-current={isActive(item.href, $page.url.pathname) ? 'page' : undefined}
                >{item.label}</a>
              </li>
            {/each}
          </ul>
        </section>
      {/each}
    </div>
    <div class="rail-footer">
      <div class="who">{$settings?.inspectorName || 'Set up your details →'}</div>
      <div class="bk" class:warn={$backupFailed}>
        {#if $backupFailed}⚠ Backup failed{:else if $lastBackupAt}✓ Backed up {$lastBackupAt}{:else}Backs up on save{/if}
      </div>
    </div>
  </nav>
  <main bind:this={main}>{@render children()}</main>
</div>

<style>
  /* Pin the shell to the viewport so the sidebar stays fixed and only main scrolls.
     The rail width scales with text size so labels don't wrap at Large/Extra-large. */
  .shell { display:grid; grid-template-columns:calc(220px * var(--fs-scale)) 1fr; height:100vh; overflow:hidden; }
  nav { background:var(--bg-surface); border-right:1px solid var(--border); display:flex; flex-direction:column; min-height:0; }
  /* When the list is taller than the window it scrolls up and down only, behind a slim scrollbar,
     so the labels keep their width. */
  .nav-groups { flex:1; min-height:0; overflow-y:auto; padding:var(--sp-3); overflow-x:hidden; scrollbar-width:thin; }
  .nav-group + .nav-group { margin-top:var(--sp-6); }
  .nav-group h2 {
    display:flex; align-items:center; min-height:calc(36px * var(--fs-scale));
    margin:0 0 var(--sp-2); padding:var(--sp-2) var(--sp-4);
    border-radius:var(--r-sm); background:var(--bg-sunken); color:var(--text-secondary);
    font-size:var(--fs-xs); font-weight:700; letter-spacing:.08em; text-transform:uppercase;
  }
  ul { list-style:none; margin:0; padding:0; }
  .nav-group li { margin-bottom:var(--sp-1); border:0; }
  a {
    display:flex; align-items:center; min-height:calc(56px * var(--fs-scale)); padding:0 var(--sp-4);
    border:0; border-left:4px solid transparent; border-radius:var(--r-sm);
    color:var(--text-primary); text-decoration:none; font-size:var(--fs-base); white-space:nowrap;
  }
  a:hover { background:var(--bg-sunken); }
  a.active { background:var(--accent-tint); border-left-color:var(--accent); color:var(--accent-strong); font-weight:600; }
  .rail-footer { padding:var(--sp-4); border-top:1px solid var(--border); display:flex; flex-direction:column; gap:2px; }
  .rail-footer .who { color:var(--text-secondary); font-size:var(--fs-sm); font-weight:600; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
  .rail-footer .bk { color:var(--text-muted); font-size:var(--fs-xs); }
  .rail-footer .bk.warn { color:var(--amber-600); }
  /* The editors pin a totals bar to the bottom of this scrolling area and report its height here as
     --dock-h (see ui/dock.ts). The scroll padding keeps a field that is scrolled to clear of the bar. */
  /* position: relative makes this the box that absolutely positioned content inside it belongs to
     (the hidden status texts, for one). Without it that content is laid out against the window,
     makes the whole document taller than the window, and bringing a field into view can then
     slide the entire app upwards. */
  main { position:relative; padding:var(--sp-8); overflow:auto; scroll-padding-bottom:calc(var(--dock-h, 0px) + var(--sp-4)); scroll-padding-top:var(--sp-4); }
</style>
