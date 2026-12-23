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
2. Under **What to make**, pick **Product** or **Part** as the **Target** and choose which one.
3. Under **How many and when**, set **Kits in total** or **Parts in total**. **Deadline** is optional. If
   the customer wants the order in parts, see
   [Split an order by dates](#split-an-order-by-dates).
4. Under **Name and customer**, give the order a **Name**, such as "Cat wands for the shelter".
   **Customer** starts with the product's customer and says "Taken from the product."; pick another one
   or **No customer**. If the customer is new, press **Add customer** under the field (see below).
5. **Spare parts against rejects** keeps the product's margin for each part unless you set a percentage or
   a number of parts for this order only.
6. Under **Colours**, each colour of each part gets a rule: the materials it may be printed in and the
   colours it accepts, by **Named colours**, **Close to a colour** or **Exact filaments**, or
   **Any filament**. **Copy to all parts** on the first block gives the other blocks the same rule.
   Once your filaments have [effects](../getting-started/spoolman.md#mark-matte-glow-and-other-effects),
   a rule also has **Effect**: pick **Glow** for ears that must glow, or **Ordinary** for filament
   without an effect. A new rule starts with **Any effect**. **Exact filaments** has no effect to pick.
7. Press **Create order**.

**Edit** on an order's page opens the same form; what the order makes stays as it is.

After you counted the parts on the shelf, press **Correct the parts made** on the order's page, or write the
number to the Telegram bot: "we have 37 handles" (see
[Tell the farm what to do](chat-bot.md#tell-the-farm-what-to-do)).

## Split an order by dates

One order can be due in parts: 30 cat wands, 12 of them by the end of October and 18 two weeks later. It
stays one order with the same rows in the queues.

![The How many and when section: 30 kits in total, 12 by one date and 18 by a later one](../../screenshots/en/order-form-dates.png)

1. Under **How many and when**, press **Split by dates**. A date you already typed as the deadline moves
   to the first row.
2. Type how many are due and by which date. **Add a date** adds a row, and the cross removes one.

The form compares the dates with the total:

- **900 missing** means the dates hold less than the total. You can save the order like this, and the
  rest has no deadline.
- **50 too many** means they hold more. The order cannot be saved until the numbers add up.
- Leave the total empty, and it becomes the sum of the dates.

Spare parts are spread over the dates. With 10% spare feather clips, a date with 100 wands needs 110
clips.

### See how each date is doing

What the farm makes for the order goes to the nearest date first. The page of an order with several dates
has two views, and the browser remembers which one you chose:

- **In short** shows how much of the whole order is made.
- **By dates** gives each date a bar, a count and what the forecast says. The **Parts** table gets a
  column such as **Missing for Oct 30**: how many of each part the nearest date still needs, less what
  prints now.

![The page of an order in the By dates view: a bar for each date, and a parts table with the column Missing for Oct 30](../../screenshots/en/order-dates.png)

A date is ready when every part for it is made, spares included. Until then it counts as the nearest one,
even after its day has passed. The **Deadline** column of the orders list, the order's rows in the queues
and the list of plates to print show the nearest date too. A plus after it in the orders list means more
dates follow; point at it to see them.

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
