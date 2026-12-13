<script lang="ts">
  import ExpenseTypeManager from '$lib/components/ExpenseTypeManager.svelte';
</script>

<h1>Expense Types</h1>
<p class="helper">
  The kinds of expense you pick from on each expense row, such as Fuel, Tires, or Office supplies.
  Summaries and the year-end report total each type separately.
</p>
<p class="helper">
  Have locked reports from before you used types?
  <a href="/expense-types/assign">Give their expenses a type</a>.
</p>

<ExpenseTypeManager category="vehicle"
  addLabel="Add a vehicle type (e.g. Car wash)"
  examples="Fuel, Tires, Insurance" />
<ExpenseTypeManager category="general"
  addLabel="Add a general/admin type (e.g. Postage)"
  examples="Office supplies, Phone & internet" />

<style>
  h1 { font-size: var(--fs-xl); font-weight: 700; margin: 0 0 var(--sp-1); }
  .helper { color: var(--text-secondary); margin: 0 0 var(--sp-3); max-width: calc(680px * var(--fs-scale)); }
  .helper:last-of-type { margin-bottom: var(--sp-6); }
  a { color: var(--accent-strong); font-weight: 600; }
</style>
