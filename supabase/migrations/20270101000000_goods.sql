-- Goods: what the shop sells (price list), stock received and corrected, cash sales, and the
-- quantities on each sale. Stock is never stored: it is stock_moves minus the lines of live
-- sales, computed on the device the same way balances are.

create table public.products (
  id          uuid primary key,                      -- generated on the device (offline-first)
  shop_id     uuid not null references public.shops(id) on delete cascade,
  key         text,                                  -- built-in catalogue item (rice, sugar...), null for the shop's own
  name        text not null check (char_length(name) between 1 and 80),
  name_ta     text,
  unit        text not null check (unit in ('kg', 'litre', 'packet', 'piece')),
  price       numeric(12, 2) check (price is null or price > 0),        -- rupees per unit
  low_at      numeric(12, 3) check (low_at is null or low_at >= 0),     -- warn at or under this
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  deleted_at  timestamptz
);
create index products_shop_idx on public.products (shop_id, updated_at);

create table public.stock_moves (
  id          uuid primary key,
  shop_id     uuid not null references public.shops(id) on delete cascade,
  product_id  uuid not null references public.products(id) on delete cascade,
  kind        text not null check (kind in ('in', 'count')),  -- goods received, or the difference found by a count
  qty         numeric(12, 3) not null,
  batch       uuid,                                  -- goods said in one sentence are undone together
  transcript  text,
  lang        text,
  created_by  uuid default auth.uid() references auth.users(id) on delete set null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  deleted_at  timestamptz
);
create index stock_moves_shop_idx on public.stock_moves (shop_id, updated_at);

create trigger products_touch    before insert or update on public.products    for each row execute function public.touch_updated_at();
create trigger stock_moves_touch before insert or update on public.stock_moves for each row execute function public.touch_updated_at();

-- Quantities on a sale: [{ product_id, name, qty, unit, price }]
alter table public.entries add column lines jsonb not null default '[]';

-- Cash sales have no customer and never change a balance.
alter table public.entries drop constraint entries_type_check;
alter table public.entries add constraint entries_type_check check (type in ('credit', 'payment', 'cash'));
alter table public.entries drop constraint confirmed_entries_complete;
alter table public.entries add constraint confirmed_entries_complete check (
  status <> 'confirmed'
  or (type is not null and amount is not null and (type = 'cash') = (customer_id is null))
);

-- ───────────────────────── row-level security ─────────────────────────

alter table public.products    enable row level security;
alter table public.stock_moves enable row level security;

create policy products_select on public.products for select to authenticated using (public.is_shop_member(shop_id));
create policy products_insert on public.products for insert to authenticated with check (public.is_shop_member(shop_id));
create policy products_update on public.products for update to authenticated using (public.is_shop_member(shop_id)) with check (public.is_shop_member(shop_id));
create policy products_delete on public.products for delete to authenticated using (public.is_shop_owner(shop_id));

create policy stock_moves_select on public.stock_moves for select to authenticated using (public.is_shop_member(shop_id));
create policy stock_moves_insert on public.stock_moves for insert to authenticated with check (public.is_shop_member(shop_id));
create policy stock_moves_update on public.stock_moves for update to authenticated using (public.is_shop_member(shop_id)) with check (public.is_shop_member(shop_id));
create policy stock_moves_delete on public.stock_moves for delete to authenticated using (public.is_shop_owner(shop_id));
