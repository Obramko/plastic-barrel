---
title: Orders and customers
description: Make an order for a product or a part, name its customer and deadline, and add a customer from the order form or from the catalog.
---

# Orders and customers

An order says how many of a product or a part the farm should make, for whom and by when. Once you put
it into a queue, its rows print until the order has every part it needs (see
[Put an order into a queue](queues.md#put-an-order-into-a-queue)).

## Make an order

Making or changing an order needs the `orders.manage` permission; admins and managers have it.

1. Open **Orders** under **Production** and press **New order**.
2. Under **What to make**, pick **Product** or **Part** as the **Target**, choose which one, and set how
   many **Kits** or **Parts**.
3. Under **Customer and deadline**, give the order a **Name**, such as "Cat wands for the shelter".
   **Customer** starts with the product's customer and says "Taken from the product."; pick another one
   or **No customer**. If the customer is new, press **Add customer** under the field (see below).
   **Deadline** is optional.
4. **Spare parts against rejects** keeps the product's margin for each part unless you set a percentage or
   a number of parts for this order only.
5. Under **Colours**, each colour of each part gets a rule: the materials it may be printed in and the
   colours it accepts, by **Named colours**, **Close to a colour** or **Exact filaments**, or
   **Any filament**. **Copy to all parts** on the first block gives the other blocks the same rule.
   Once your filaments have [effects](../getting-started/spoolman.md#mark-matte-glow-and-other-effects),
   a rule also has **Effect**: pick **Glow** for ears that must glow, or **Ordinary** for filament
   without an effect. A new rule starts with **Any effect**. **Exact filaments** has no effect to pick.
6. Press **Create order**.

**Edit** on an order's page opens the same form; what the order makes stays as it is.

## Customers

A customer is a name a product or an order can carry. The farm keeps its customers in the catalog: open
**Catalog**, then **Products**, and the **Customers** list is at the bottom of the page. There you can
**Add customer**, rename one, or archive one the farm no longer works for. An archived customer stays on
the products and orders that already name it, and new orders do not offer it.

Adding, renaming and archiving customers needs the `catalog.manage` permission; admins and managers have
it.

### Add a customer while you make an order

When the customer of a new order is not on the list yet, you do not have to leave the form:

1. Under **Customer**, press **Add customer**.
2. Type the customer's name, such as "Whisker shop", and press **Add customer** in the dialog.

The new customer joins the catalog's list and becomes the order's customer. Nothing else on the form
changes, and the order is made only when you press **Create order**. A name another customer already has
is refused; the dialog says so and keeps what you typed.

**Add customer** shows only to people with `catalog.manage`. Without it, ask someone who has it to add
the customer on the **Products** page, then pick it in the order.

## Next

[Lay out the queues](queues.md) and put the order into one.
