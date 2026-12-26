# Prep & Batch Lists development notes

This feature branch is verified and deployed to the development Firebase Hosting site only after CI succeeds. Production release remains pending explicit approval.

Configuration is required before use: define real sub-recipes, raw ingredient quantities, batch yields, day-of-week par levels, shelf life, reservation units per guest, POS demand product IDs, buffer quantities, and evening pull quantities. No sample records are seeded.

Prepared sub-recipes can be selected as components in Recipes & Costing. POS recipe deductions consume the sub-recipe inventory balance; actual batch input costs roll into its weighted unit cost when ingredient costs are configured.
