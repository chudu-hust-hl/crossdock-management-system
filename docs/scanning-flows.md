# Scanning flows

This document is the source of truth for dock scanning and for the status changes that follow each dock action. Collections, field names, and status enums are defined in [`domain-model.md`](./domain-model.md). How a booking creates items, child shipments, and routes is defined in [`business-workflows.md`](./business-workflows.md). This flow is implemented in the backend `dock-tasks` module (the dock endpoints, and the rule that decides when an action is complete), in one consumer of `dock.item.handled` that lets each module write the data it owns (§3, §8), and in the `messaging` module (RabbitMQ). The dock desk, where a person works one cross-dock, is specified in §12. A booking has no barcode. The first inbound assigns one, once, and prints a label that is not stored. A later dock scans that same label. To move one item into or out of a dock, **two tasks** are created together: a scan task and a `PHOTO` task. They may be completed in either order. The item, the next tasks, and every status change follow only when both are `COMPLETED`. Scanning stays off the route page.

Read this file before adding a scan API, a dock screen, a DockTask write, or a RabbitMQ client. Do not invent a second status machine. If a change here conflicts with `domain-model.md`, stop and ask; do not edit the domain model silently.

## 1. What a scan is

A scan records one physical fact about one item at one location: the item arrived, the item left, or the item is missing. The HTTP request stores the task that was done. When an action is complete, the request creates the next tasks and publishes one message; a consumer then lets each module update the data it owns: the item, then the route, then the shipments.

Every leg gets its own route at booking, with a `PICKUP` stop at the leg's start and a `DROPOFF` stop at its end ([`business-workflows.md` §5](./business-workflows.md#5-routing)). A `DOCK_MANAGER` may later put several legs on one route with `PUT /routes/:id`, so a route may have many stops and carry unrelated legs. The rules below work the same on both. A child shipment is a leg. The root shipment is the booking. The root is never placed on a route. A path through two provinces is three legs:

1. **A → A'.** Store to the pickup dock.
2. **A' → B'.** Dock to dock.
3. **B' → B.** Dock to the drop-off store.

The same province has two legs, A → A' and A' → B, and no dock–dock leg.

No DockTask is created by booking or by route assignment. The first tasks appear when confirm pickup (§4.1) has run, and that request creates them (§5).

## 2. Words

| Word | Means |
| --- | --- |
| Leg | A child shipment. `parentId` points at the root. |
| Stop | One embedded stop on a route, identified by its location and its type (`PICKUP` or `DROPOFF`). A route has two or more stops. There is no RouteStop collection. |
| Leg's stops | The `PICKUP` stop at the leg's point 1 and the `DROPOFF` stop at its point 2. A leg is handled only at these two stops. |
| Expected item | At a stop: an item with a row for one of the stop's legs, and whose status is not `EXCEPTION`. |
| Pair | The scan task and the `PHOTO` task of one item at one stop. Their key is the same `itemId`, `routeId`, `locationId`, and `shipmentId` (the leg). There is one pair per key. A route carries at most one leg of each booking ([`business-workflows.md`](./business-workflows.md), `PUT /routes/:id`), so an item has at most one row on a route and one pair per stop. |
| Handled | The item's action at this stop is committed: both tasks of its pair are `COMPLETED` (or the missing task is); a pickup or a delivery at a store has no task and is handled when the request is accepted. A route keeps no mark for it: the stop status is computed from the tasks (§6). |
| Last known location | `Item.currentLocationId`. It changes when a committed scan or a manual delivery confirms the item is there. While the item is `IN_TRANSIT` it still shows the place it left. |

Status values already in the schemas:

| Entity | Values this flow uses |
| --- | --- |
| Item | `CREATED`, `IN_TRANSIT`, `AT_DOCK`, `DELIVERED`, `EXCEPTION` |
| Shipment, root (booking) | `CREATED`, `IN_TRANSIT`, `AT_DOCK`, `COMPLETED`, `EXCEPTION` (`CANCELLED` is set by hand) |
| Shipment, leg | `CREATED`, `IN_TRANSIT`, `COMPLETED`, `EXCEPTION` (`CANCELLED` is set by hand). A leg is never `AT_DOCK`: reaching its destination, a dock or the store, is `COMPLETED`. |
| Route | `PLANNED`, `IN_PROGRESS`, `COMPLETED` |
| Route stop | `PENDING`, `PROCESSING`, `COMPLETED`, `FAILED` |
| Delivery point | `PENDING`, `PROCESSING`, `COMPLETED` |
| DockTask | `PENDING`, `COMPLETED` |

`CANCELLED`, `FAILED` (of a task), `ARRIVED`, `IN_PROGRESS` (of a task), and `INSPECTION` are not used here. `FAILED` of a stop is set only by the operator (§6). A scan task does not store a photo; the photo is its own `PHOTO` task (§4.6).

`Item.shipmentId` is the booking (root shipment) the item belongs to. It is set at booking and never changes. `currentLegId` is the leg that carries the item. It is set only while the item is `IN_TRANSIT`, and absent while it waits (`CREATED`), is at a dock (`AT_DOCK`), is `DELIVERED`, or is `EXCEPTION`. The root's `itemIds` lists the Items of the booking; a leg's `itemIds` lists the Items it carries (a subset), and a leg's Items are never derived from `Item.shipmentId`.

The route's `items` are rows `{ itemId, shipmentId (the leg) }`. A row holds no item data and no marks: the code, description, unit, weight and barcode are read from the Item whenever a route is shown. There are no `leftAt` or `arrivedAt` marks; a stop's progress is computed (§6). `driverName` and `vehiclePlate` stay the fixed placeholders.

`performedBy` on every task a dock action completes is the id of the logged-in caller, taken from the token ([`domain-model.md` §4.2](./domain-model.md#42-user)). A `PENDING` task has no `performedBy` until someone completes it. Booking still writes the placeholder ULID `01ARZ3NDEKTSV4RRFFQ69G5FAV` on a route's `createdBy`; the dock actions do not change it.

## 3. What the request writes, and what the consumer writes

MongoDB in this project is a standalone server. A request cannot commit the task, the item, the route, and both shipments in one transaction. The work is therefore split in two, and a short delay between them is accepted (§8).

**The request writes the tasks, then publishes once.**

1. Complete the task the caller worked on (a scan task or a `PHOTO` task), or create the `COMPLETED` missing task (§4.4), or resolve that missing task when the item is found again (§4.8). Pickup and delivery (§4.1, §4.5) are not scans and write no task.
2. Decide whether the action is complete:
   - A scan or a photo: load the other task of the pair (same `itemId`, `routeId`, `locationId`, and leg `shipmentId`, ignoring tasks closed by "mark missing"). The action is complete when both are `COMPLETED` and neither was closed by "mark missing" (`metadata.reason` is not `MISSING`). While one of them is `PENDING` the request ends here: nothing is created and nothing is published.
   - Missing, found again, pickup, and delivery are complete at once.
3. When the action is complete, create the next pair of tasks when §5 says so, then publish one `dock.item.handled` message (§8). The message carries `action`, `taskId` (none for a pickup or a delivery), and the item, route, location, and leg ids.
4. Return success. A scan or photo answer lists the pair it created in `pendingTasks`. The item, the route, and the shipments are updated by the consumer a moment later.

The same function does steps 3 for every action. A failed publish answers `503` after the task is saved; the caller repeats the request, which completes nothing again (§4.2, §4.6), creates no second pair, and publishes again. If the API process stops after the task was saved and before the publish, the action is published again when the API starts (§8, Recovery after a crash).

**One consumer writes the rest.** `ItemHandledConsumer` (in the `dock-tasks` module) reads `crossdock.item-handled` and calls three services in this order. Each service writes only its own collection:

| Step | Service | Writes |
| --- | --- | --- |
| 1 | `ItemsService.applyHandled` | The item's `status`, `currentLocationId`, `currentLegId` (§4.7). |
| 2 | `RoutesService.applyHandled(event, progress)` | The status of the stop of the event, the route status and `actualWindow`. `progress` is built by the consumer from the DockTasks (§6). |
| 3 | `ShipmentStatusService.apply` | The status of every leg of the route and its two `deliveryInfos`, then each root's status and its delivery points, all from the items' positions on the path (§6). A leg's status and points use only that leg's `itemIds`; the root's use all its items. |

The consumer builds `progress` between steps 1 and 2 because it belongs to the `dock-tasks` module, which owns DockTask. `RoutesService` never reads tasks. Every status of a Shipment, Route or RouteStop is written through the status-log helper, which also appends its `statusChangeLog` entry ([`schema-design.md` §2](./schema-design.md#status-change-log--utilsstatus-logutilts)).

A module calls another module only through that module's exported service: `DockTasksService` reads items, routes, shipments, and locations through `ItemsService`, `RoutesService`, `ShipmentsService`, and `LocationsService`, and never writes their collections. Only a request creates a DockTask; the consumer creates none.

If a step fails, the whole message is retried (§8). Every step sets values or moves a status forward only, so the steps that already ran write the same result again.

## 4. The actions

Each action is one API call. A scan task that is not `PENDING` is rejected. The scan does not create an Item. The work page lists every item still to handle. The barcode cell is empty until the first inbound assigns one (§12).

To move one item in or out of a dock, the pair of tasks (a scan and a photo) exists before the operator starts (§5). The operator calls scan with the scan task's id and the barcode, and photo with the photo task's id. Either call may come first. Neither call changes the item. When the second task is completed, that request commits the action (§3). There is no way to commit a scan without its photo. Assigning a barcode is a third call, used only when the item has none, and it publishes nothing. Manual pickup, manual delivery, and mark missing do not use a photo or a barcode.

### 4.1 Confirm pickup at the store

The operator confirms that the truck has taken the goods at one `PICKUP` stop whose location is a store, with `POST /dock-tasks/confirm { routeId, locationId, type: 'PICKUP' }` (§11). There is no barcode scan at the store and no photo.

Leaving the store is not a scan, so **no `DockTask` is written** for it. The request, for every expected item of that stop's legs that is still `CREATED`, creates the next pair at the leg's destination when that is a dock (§5: `SCAN_INBOUND` and `PHOTO`, both `PENDING`) and publishes `dock.item.handled` with `action: MANUAL_PICKUP` and no `taskId`. The answer lists the created pair in `pendingTasks`.

The consumers then set:

| Target | Result |
| --- | --- |
| Item | `IN_TRANSIT`, `currentLegId` the leg, `currentLocationId` unchanged (still the store) |
| The store stop | `COMPLETED`: a store stop has no tasks, so the confirm handles the whole stop at once. `actualWindow.from` is now if it was empty, and `actualWindow.to` now. |
| Other stops of the route | Unchanged. |
| Route | `IN_PROGRESS`. `actualWindow.from` is now if it was empty. |
| Leg | `IN_TRANSIT`. Its point 1 (`PICKUP`) follows the items that left it (§6). |
| Root | `IN_TRANSIT`, unless some item is already `EXCEPTION` (§6). Its `PICKUP` point follows the items that left it. |

A route that is not `PLANNED` cannot be picked up again, and a stop that is not a store is `409`.

### 4.2 Scan in at a dock

The operator chooses the dock and the route that arrives there. The waiting list shows, for each item, its scan task and its photo task (§5). What the operator does next depends on whether the item already has a barcode. A second barcode is never issued.

**No barcode yet.** This is the first inbound, the store–dock arrival at dock A'. The waiting row shows the item and an empty barcode. `POST /dock-tasks/barcode` takes `{ taskId }`, the id of the item's `PENDING` scan task. The caller is `SYS_ADMIN` or `DOCK_OPERATOR`. A task that is not a non-deleted `PENDING` `SCAN_INBOUND` or `SCAN_OUTBOUND` is `404`. The task is usually the scan-in. It is the scan-out when the item was marked missing on its first arrival, before it was ever labeled, and found again later (§4.8): the item then gets its barcode at the scan-out, and an item that already has one keeps it.

If `Item.barcode` is already set, the call returns that value and writes nothing. If it is empty, the call generates `B-<nnnn>-<MMYY>` through `MetadataService` (key `BARCODE-<MMYY>`). `ItemsService` saves it on the Item. Routes need no copy: they read the barcode from the Item. It does not complete a task, does not create a task, and does not publish. A generated value that collides with an existing barcode, including a soft-deleted item, is not kept; the call answers `409` and leaves the item empty. The page prints a label from the item code, the barcode, the description, the unit, the weight, the shipment code, and the route number. The label is not stored. Printing again uses the same barcode.

The operator sticks the label and scans it with `POST /dock-tasks/scan`. The scanned value must be the barcode just assigned.

**Barcode already set.** Every later inbound, and a retry of a first inbound that already labeled the item, does not assign again. The operator scans the existing label. Reprinting prints the same barcode and writes nothing.

`POST /dock-tasks/scan` takes `{ taskId, barcode }`. `taskId` is a `PENDING` `SCAN_INBOUND` (or `SCAN_OUTBOUND`, §4.3) task. The barcode must equal the barcode of that task's own item. The call completes the scan task (`status: COMPLETED`, `completedAt`, `performedBy`). It does not change the item. When the photo task of the pair is already `COMPLETED`, the same request creates the next pair and publishes `dock.item.handled` (§3). Scanning a task that is already `COMPLETED` is not an error: it writes nothing and only checks the pair again, so a request that stopped before it published can be repeated. An item with no barcode cannot be scanned.

`POST /dock-tasks/photo` (§4.6) completes the photo task of the same pair. The order of the two calls does not matter.

When both tasks of the pair are `COMPLETED`, the request that completed the second one creates the next pair (§5) and publishes `dock.item.handled` with `action: SCAN_INBOUND`. The consumer then sets the item (§4.7):

| Field | Value |
| --- | --- |
| `status` | `AT_DOCK` |
| `currentLocationId` | This dock |
| `currentLegId` | Removed: the item is no longer on a leg |

The Routes consumer then recomputes the **`DROPOFF` stop** of this route at the dock from the tasks (§6). The consumer sends it `handledItemIds` (items whose `SCAN_INBOUND` task and `PHOTO` task at this stop are both `COMPLETED` and not closed by `MISSING`) and `missingItemIds`:

| What the stop has | Stop | Route |
| --- | --- | --- |
| Some item handled or missing, and at least one expected item not handled | `PROCESSING`. `actualWindow.from` is now if it was empty. | `IN_PROGRESS` (unless it is already `COMPLETED`). |
| Every expected item handled | `COMPLETED`. `actualWindow.to` is now. | `COMPLETED` when every stop is `COMPLETED` or `FAILED`, otherwise `IN_PROGRESS`. |

The leg and the root points follow the items' positions (§6). An item already `EXCEPTION` is not expected, so it does not keep the stop open.

One item finishing its own scan does not finish the stop while another leg at the same stop still has an item not handled, and a stop does not finish the route while another stop is still open.

### 4.3 Scan out at a dock

The operator chooses the dock and the route that leaves it. The pending outbound pairs exist because each item was scanned in (§5), so each of those items already has a barcode. The waiting table lists that barcode. The operator matches it with the camera or by typing, with `POST /dock-tasks/scan { taskId, barcode }`, and takes the photo with `POST /dock-tasks/photo`, in either order. When both tasks of the pair are `COMPLETED`, the request that completed the second one publishes `dock.item.handled` with `action: SCAN_OUTBOUND`, and the item becomes `IN_TRANSIT` with `currentLegId` equal to the outbound leg. `currentLocationId` stays this dock until a later scan-in or delivery confirms the next place. Outbound does not assign a barcode. Reprinting prints the one the item already has.

An item counts as scanned out only when both tasks are done. A pair with only one task done is not handled, so it still blocks the truck. The departure rule is otherwise unchanged.

The first committed scan or confirm on a route that is still `PLANNED` takes the route out of `PLANNED`: the route becomes `IN_PROGRESS` as soon as some stop is not `PENDING` (§6). A half-done pair does not. A route that is not `PLANNED` does not accept `addShipmentCodes`, `removeShipmentIds` or `stopOrder` ([`business-workflows.md` §5](./business-workflows.md#5-routing)), so a truck that has started loading does not gain new shipments.

The truck may leave only when every expected item at this `PICKUP` stop has been handled. Handled here means either a committed scan-out (scan and photo both `COMPLETED`) or a missing task at this stop (§4.4). An item that is expected here but has no outbound pair yet (it was never scanned in) still blocks departure until it is scanned out or marked missing. The screen shows those items as not ready. There is no automatic move onto another route.

| What the stop has | `PICKUP` stop | Route | Legs that have at least one item now `IN_TRANSIT` |
| --- | --- | --- | --- |
| Some handled, not all | `PROCESSING` | `IN_PROGRESS` | Each such leg is `IN_TRANSIT`. Its point 1 is `PROCESSING`. |
| All handled | `COMPLETED`, `actualWindow.to` now | `IN_PROGRESS`, or `COMPLETED` if this was the last open stop | Those legs are `IN_TRANSIT`. Their point 1 is `COMPLETED` when every non-exception item has left it. |

The `DROPOFF` stop of the same leg stays `PENDING` until the first scan-in there. The root's point for the dock just left is `COMPLETED` only when every non-exception item of the booking has left it.

The last dock uses the same scan-out. Leaving the dock does not deliver the goods. The store is confirmed by §4.5.

### 4.4 Mark an item missing

The operator marks one expected item missing so the rest of the route can leave. `SYS_ADMIN`, `DOCK_MANAGER`, and `DOCK_OPERATOR` may do this. It is allowed whether or not the item was scanned in, and whether or not one task of its pair is already done. A photo is not required. Marking a pair that is half done abandons it: both tasks are completed, and the item does not move as a scan. The missing action is published by this call.

`POST /dock-tasks/missing` takes `{ routeId, locationId, itemId, note }`. The request writes:

| Write | Value |
| --- | --- |
| The open scan task and the open `PHOTO` task for this item, route, and location, if they exist | `COMPLETED`, `completedAt` now, `performedBy` the caller. This closes the work items so they no longer block the stop. |
| New DockTask | `type: EXCEPTION`, `status: COMPLETED`, `errorCode: MISSING`, `errorMessage` a short operator note, same `itemId`, `routeId`, `locationId`, and the leg ids of the task it closed. `metadata.reason: MISSING`. |

The request itself publishes one `dock.item.handled` with `action: MISSING` and the `EXCEPTION` task as `taskId`. It creates no next pair and does not check the pair: the open pair was closed with `metadata.reason: MISSING`, so a repeated scan or photo of it never commits. The consumer then sets the item to `EXCEPTION` (`currentLocationId` and `currentLegId` are left as they are, so the item stays where it was last confirmed) and recomputes **every stop of the route** without that item, because the missing item may also have been expected at a later stop (for example the `DROPOFF` stop at the next dock), which could otherwise never become `COMPLETED`. The `EXCEPTION` task is how the stop knows the item was missing here (`missingItemIds`).

The item is no longer expected on this route or on any later leg, until it is found again (§4.8). The other items continue. The leg's own status follows §6, so one missing item does not freeze the items that already left. The root becomes `EXCEPTION`.

A `COMPLETED` task is never edited afterwards. Marking missing creates the `EXCEPTION` row; it does not rewrite a scan that already happened. The one exception is the `EXCEPTION` task itself: when the item is found again, only its `metadata` gets `foundAt`, `foundBy`, and `foundNote` (§4.8).

### 4.5 Confirm delivery at the store

The operator confirms that the goods of one `DROPOFF` stop whose location is a store were handed over, with `POST /dock-tasks/confirm { routeId, locationId, type: 'DROPOFF' }`. There is no barcode scan at the store and no photo. Every expected item of that stop's legs must already be `IN_TRANSIT` on its leg (they were scanned out of the last dock). Otherwise the call is rejected.

Handing over at the store is not a scan either: **no `DockTask` is written**. The request publishes `dock.item.handled` with `action: MANUAL_DELIVERY` and no `taskId` for every expected item. No next pair follows.

The consumer then sets the item to `DELIVERED` (`currentLocationId` the store, `currentLegId` removed), the stop to `COMPLETED`, the route to `COMPLETED` when every stop is `COMPLETED` or `FAILED`, the leg to `COMPLETED`, and the leg's `DROPOFF` point to `COMPLETED`. The root's `DROPOFF` point is `COMPLETED`. The root itself is `COMPLETED` only when no item of the booking is `EXCEPTION` (§6).

### 4.6 Photograph an item

The photo is a task of its own, created `PENDING` together with its scan task (§5). `POST /dock-tasks/photo` takes `taskId`, the id of that `PHOTO` task, and the file. The task must be a non-deleted `PENDING` `PHOTO` task, otherwise `404`. A task that is already `COMPLETED` is not an error and gets no second file: the call only checks the pair again, as for a scan (§3). The call does not need a barcode match first; the two tasks of a pair may be done in either order.

The file is a JPEG or PNG, at most 10 MB, checked by its media type and its first bytes. The request checks the broker before it writes (`503`, nothing stored). It then writes the file under `POD_DIR` as `<locationId>/<yyyy-MM>/<dd>/<photo task id>.jpg` or `.png`, where the folders are the dock of the task and the UTC day of `completedAt`, completes the `PHOTO` task (`status: COMPLETED`, `completedAt` now, `performedBy` the caller, `metadata.podPath` the file path), and, when the scan task of the pair is also `COMPLETED`, creates the next pair and publishes `dock.item.handled` (§3). `POD_DIR` defaults to `uploads/pod` under `backend/` and is not committed. There is no object store. The file is removed if the update fails. There is no skip.

`GET /dock-tasks/:id/photo` returns the stored picture of a `COMPLETED` `PHOTO` task, with its `image/jpeg` or `image/png` type. `SYS_ADMIN` and `ADMIN` see every photo. A `DOCK_MANAGER` or `DOCK_OPERATOR` sees the photos of their own docks only (`403` otherwise). An unknown task, a task that is not a `PHOTO`, a task that is not `COMPLETED`, a missing file, or a `podPath` outside `POD_DIR` is `404`. On the dock page the Photo tile of an item whose photo is taken opens this picture for every role that may open the page; the tile of an item whose photo is due still opens the camera.

Until the scan task of the pair is also `COMPLETED`, the item is unchanged, no next pair exists, and nothing is published.

### 4.7 What each service does with an action

The request publishes `dock.item.handled` with an `action`, the `taskId` that decided it (the scan task of a pair, or the missing task, also for a found item; none for a pickup or a delivery), and the item, route, location, leg, and root ids. The three services read only that message and the data of their own module.

| `action` | Item `status` | Item `currentLocationId` | Item `currentLegId` |
| --- | --- | --- | --- |
| `MANUAL_PICKUP` | `IN_TRANSIT` | unchanged | the leg |
| `SCAN_INBOUND` | `AT_DOCK` | the task's location | removed |
| `SCAN_OUTBOUND` | `IN_TRANSIT` | unchanged | the leg |
| `MANUAL_DELIVERY` | `DELIVERED` | the task's location | removed |
| `MISSING` | `EXCEPTION` | unchanged | unchanged |
| `FOUND` | `AT_DOCK` | the task's location | removed |

The route writes no row mark: it computes the stop from the DockTasks the consumer passes in (§6).

**The item never goes backwards.** `ItemsService` writes the item only from the state the action expects. A message that arrives twice, or late after the item has moved on, matches nothing and is skipped without an error:

| `action` | The item must be |
| --- | --- |
| `MANUAL_PICKUP`, `SCAN_OUTBOUND` | `CREATED` or `AT_DOCK`, with `currentLocationId` equal to the task's location |
| `SCAN_INBOUND`, `MANUAL_DELIVERY` | `IN_TRANSIT`, with `currentLegId` equal to the leg of the message |
| `MISSING` | anything but `DELIVERED` or `EXCEPTION` |
| `FOUND` | `EXCEPTION` |

An item that does not exist is still an error and goes through the retry path (§8). A skipped item step does not stop the consumer: the route and shipment steps still run, and they only move statuses forward.

### 4.8 Found again at a dock

An item marked missing (§4.4) may turn up. The operator records it where it had been marked missing, so the item goes back into the flow. `SYS_ADMIN`, `DOCK_MANAGER`, and `DOCK_OPERATOR` may do this, a manager or operator at their own docks only. The item returns to `AT_DOCK` at that dock; this is the only way out of `EXCEPTION`.

`POST /dock-tasks/found` takes `{ routeId, locationId, itemId, note? }`. The request checks, in this order, and writes nothing when one fails:

| Check | Answer |
| --- | --- |
| The route exists, and the Location is a stop of the route | `404` |
| The Location is a `CROSS_DOCK`. An item is found again at a dock only. | `409` |
| The item has a row on the route | `404` |
| The **latest** `EXCEPTION` task with `errorCode: MISSING` of this item is on this route and at this Location. An older, already resolved loss on another route does not count. | `404` |
| The item is `EXCEPTION` | `409` |

The request writes:

| Write | Value |
| --- | --- |
| The `EXCEPTION` task found above | `metadata.foundAt` now, `metadata.foundBy` the caller, `metadata.foundNote` the note. Only when `foundAt` is not set yet. The task stays `COMPLETED` and is not otherwise edited. |
| Next pair (§5) | A new `SCAN_OUTBOUND` and `PHOTO` pair, as below. |

The request then publishes one `dock.item.handled` with `action: FOUND`, the `EXCEPTION` task as `taskId`, and `legId` equal to the task's `inboundLegId`, else its `outboundLegId`, else its `shipmentId`. A repeated request after a `503` works: the task may already carry `foundAt` while the item is still `EXCEPTION`, and then only the publish is repeated.

The Items consumer ignores a `MISSING` or `FOUND` message whose task is not the item's latest loss, or whose state no longer fits (a `FOUND` of a loss that has no `foundAt`, a `MISSING` of a loss that is already found). A message that runs again after the item has moved on therefore changes nothing and writes no status log entry.

What the next pair is depends on where the item was lost:

- **Missing on arrival** (the task has `inboundLegId`): the item is now at the dock, as after a scan-in. The next pair is the one of §5 for a scan-in: `SCAN_OUTBOUND` and `PHOTO` of the next leg, on the route of that leg, at this dock. No scan-in pair is created; there is nothing to scan in.
- **Missing on leaving** (the task has `outboundLegId`): the item was at the dock waiting to leave. A **new** `SCAN_OUTBOUND` and `PHOTO` pair is created for the same leg, route, and Location.

The pair that "mark missing" closed stays as it is (`COMPLETED`, `metadata.reason: MISSING`). It is ignored when the next pair is created and when the two tasks of a pair are looked up (§3, §5), so the new pair is not skipped and a new photo is required.

The consumer then sets:

| Target | Result |
| --- | --- |
| Item | `AT_DOCK`, `currentLocationId` this dock, `currentLegId` removed (§4.7). |
| Stops of the route | Every stop is recomputed, as for a missing item (§4.4), now with the item expected again. The `DROPOFF` stop at this dock counts an item found after a missing on arrival as handled, since it has arrived there (§6). A stop that is already `COMPLETED` or `FAILED` does not move backwards. |
| Legs and root | Recomputed from the items' positions (§6). The root leaves `EXCEPTION` when no other item of the booking is `EXCEPTION`. |

## 5. When the next tasks are created

The request that completes an action (§3) creates the next pair before it publishes `dock.item.handled`. A pair is a scan task and a `PHOTO` task, both `PENDING`, with the same `itemId`, `routeId`, and `locationId`. The consumer creates no task. The request lists the pair in `pendingTasks`, so the dock screen shows the next job at once, even while the queue is down.

| Action that just committed | Next pair (scan task + `PHOTO` task) | `routeId` | `locationId` | Leg fields |
| --- | --- | --- | --- | --- |
| Manual pickup or scan out of leg L, and L's destination is a dock | `SCAN_INBOUND` + `PHOTO` | The route of L | The dock at L's point 2 | `shipmentId` and `inboundLegId` = L |
| Scan in of leg L at dock D, and a later leg exists | `SCAN_OUTBOUND` + `PHOTO` | The route of the next leg | Dock D, the dock the item is in | `shipmentId` and `outboundLegId` = that next leg |
| Manual pickup or scan out of leg L, and L's destination is a store | None. The store is confirmed manually. | | | |
| Scan in at dock D and no later leg exists | None | | | |
| Mark missing | None | | | |
| Found again, missing was on arrival of leg L at dock D | `SCAN_OUTBOUND` + `PHOTO`, as after a scan in of L at D | The route of the next leg | Dock D | `shipmentId` and `outboundLegId` = the next leg |
| Found again, missing was on leaving by leg L at dock D | `SCAN_OUTBOUND` + `PHOTO`, new | The route of L | Dock D | `shipmentId` and `outboundLegId` = L |
| Confirm delivery | None | | | |
| Scan or photo alone, pair not complete | None | | | |
| Assign a barcode | None. The item gains `barcode`. | | | |

The next pair is chosen from the **leg's own ends**, not from the first and last stop of the route: after the scan-in of leg L, the next leg (the one that starts at this dock) and its route come from `ShipmentsService` and `RoutesService`; after a pickup or scan-out of L, the destination is L's delivery point 2. `DockTasksService` does not read their collections.

A pair is inserted only if the item has no non-deleted task, in any status, with the same `type`, `routeId`, `locationId`, and leg (`shipmentId`), not counting tasks that "mark missing" closed (`metadata.reason: MISSING`). The leg is part of the key so that a pair always names the leg it moves; a route carries at most one leg of each booking, so one item never has two pairs of the same type at one stop. A request that is repeated, and two requests that finish the two tasks of a pair at the same moment, must not create a second pair, and must not create a pair again after the first one was completed.

`shipmentId` on a DockTask is the leg this task is about, and that leg is one of the route's `shipmentIds`. `SCAN_INBOUND` always has `inboundLegId` set to that leg and `outboundLegId` null. `SCAN_OUTBOUND` always has `outboundLegId` set and `inboundLegId` null. A `PHOTO` task copies `shipmentId`, `inboundLegId`, and `outboundLegId` from its scan task. `EXCEPTION` copies the leg ids of the task it closed.

## 6. Status rules

Statuses are computed, never marked. Every change of a Shipment, Route or RouteStop status goes through the one status-log helper, so each change is also one entry of its `statusChangeLog`, and a retried message adds nothing.

**Where an item is on its path.** A booking's path is its root `deliveryInfos` sorted by `sequence`: points 0..n. Leg i goes from point i to point i+1, and the legs chain. A pure function gives the **position** of an item: `CREATED` is 0; `IN_TRANSIT` on leg j (`Item.currentLegId` is `childrenIds[j]`) is j + 0.5; `AT_DOCK` or `DELIVERED` at path point p (`Item.currentLocationId`) is p. `EXCEPTION` items are left out everywhere. For leg i, an item has **left the origin** when its position is above i, and **reached the destination** when it is at least i + 1.

**Found again.** An item found again (§4.8) is `AT_DOCK` at a dock of its path, so it has a position again and counts in every rule below, as an item that was never missing. A leg or a root that was `EXCEPTION` only because of it follows the tables again; a leg status still never goes backwards.

**Leg.** The shipments consumer (`ShipmentStatusService`) sets a leg from the positions of the items. It no longer reads route stops. Statuses only move forward.

| Condition | Leg status |
| --- | --- |
| Rows exist and every item of the leg is `EXCEPTION` | `EXCEPTION` |
| Every item that is not `EXCEPTION` has reached the destination (a dock or the store) | `COMPLETED` |
| Any item that is not `EXCEPTION` is `IN_TRANSIT` on this leg | `IN_TRANSIT` |
| Otherwise | `CREATED` |

A leg's point 1 and point 2 follow the counts above: point 1 is `PENDING` when no item has left, `PROCESSING` when some have, `COMPLETED` when every non-exception item has. Point 2 does the same with "reached".

The root is one status for the whole booking:

| Condition, first match wins | Root status |
| --- | --- |
| Any item is `EXCEPTION` | `EXCEPTION` |
| The last leg is `COMPLETED` | `COMPLETED` |
| Any leg is `IN_TRANSIT` | `IN_TRANSIT` |
| Any other leg is `COMPLETED` | `AT_DOCK` |
| Otherwise | `CREATED` |

A booking can therefore be `EXCEPTION` while some of its items are still moving or already `DELIVERED` (an item's status). The item rows are what show which packages continued. The root status is the signal that the booking needs attention.

**Root points** are computed from the same positions. Root point 0 (the pickup) follows "left" (position above 0). Root point p, from 1 on, follows "reached" (position at least p). A point is `PENDING` when no active item qualifies, `PROCESSING` when some do, and `COMPLETED` when all do. `actualWindow.from` is set the first time a point leaves `PENDING`, and `actualWindow.to` when it becomes `COMPLETED`.

**Stop.** `RoutesService.applyHandled(event, progress)` sets the stop of the event, that is the stop identified by the route, the location and the stop type. The consumer in `dock-tasks`, which owns DockTask, supplies `progress`: `{ handledItemIds, missingItemIds, confirmed }`.

- At a dock stop, an item is **handled** when its scan task (`SCAN_OUTBOUND` at a `PICKUP` stop, `SCAN_INBOUND` at a `DROPOFF` stop) and its `PHOTO` task for this route and location are both `COMPLETED` and not closed by `MISSING`. `missingItemIds` are the items with a `COMPLETED` `EXCEPTION` task (`errorCode: MISSING`) for this route and location, not counting a task that has `metadata.foundAt`. An item whose missing task at this location has `foundAt` and `inboundLegId` (found after it was missing on arrival, §4.8) is also handled at a `DROPOFF` stop there.
- At a store stop there are no tasks. A `MANUAL_PICKUP` or `MANUAL_DELIVERY` means `confirmed: true`, and the stop becomes `COMPLETED`, since the confirm handles the whole stop at once.
- At a dock stop, **expected** is every row of the stop's legs whose item is not `EXCEPTION`. The stop is **touched** when some item is handled or missing. Not touched is `PENDING`. Touched, with every expected item handled, is `COMPLETED`. Otherwise `PROCESSING`.
- A stop never moves backwards. A `FAILED` stop is never overwritten.

**Route.** When every stop is `COMPLETED` or `FAILED`, the route is `COMPLETED` and `actualWindow.to` is now. Otherwise, when any stop is not `PENDING`, it is `IN_PROGRESS` and `actualWindow.from` is now if it was empty. Otherwise it is `PLANNED`. The route never moves backwards. The stops and the route are saved in one `route.save()`.

**`FAILED`.** Only the operator sets it, with `failStops` on `PUT /routes/:id` ([`business-workflows.md` §5](./business-workflows.md#5-routing)), on any non-deleted route and on a stop that is not already `COMPLETED` or `FAILED`. The route status is then recomputed. A `FAILED` stop or route does **not** block a scan, a photo, a missing item or a confirm: it only holds a status.

Statuses do not move backwards. A second run of the same message writes the same values.

## 7. Worked example

One booking, two boxes, different provinces, each leg on its own route. Both boxes stay together until box 2 is marked missing at dock A'. Each "Scan in" and "Scan out" row is the moment both tasks of that item's pair (scan and photo) are `COMPLETED`, in either order, and the consumer has run. One task alone changes none of these cells.

| Step | Box 1 | Box 2 | Route of this step | Leg of this step | Root |
| --- | --- | --- | --- | --- | --- |
| Booked | `CREATED` at store A | `CREATED` at store A | Three routes, one per leg, all `PLANNED` | All `CREATED` | `CREATED` |
| Confirm pickup | `IN_TRANSIT` on leg 1 | `IN_TRANSIT` on leg 1 | Leg 1 route `IN_PROGRESS`, `PICKUP` stop at the store `COMPLETED` | Leg 1 `IN_TRANSIT` | `IN_TRANSIT` |
| Scan in box 1 at A' | `AT_DOCK` at A' | still `IN_TRANSIT` | `DROPOFF` stop at A' `PROCESSING` | Leg 1 stays `IN_TRANSIT` | `IN_TRANSIT` |
| Scan in box 2 at A' | `AT_DOCK` at A' | `AT_DOCK` at A' | `DROPOFF` stop at A' `COMPLETED`, leg 1 route `COMPLETED` | Leg 1 `COMPLETED` | `AT_DOCK` |
| Scan out box 1 at A' | `IN_TRANSIT` on leg 2 | `AT_DOCK` at A', outbound pair still `PENDING` | Leg 2 route `IN_PROGRESS`, `PICKUP` stop at A' `PROCESSING`. No leg can join it any more. | Leg 2 `IN_TRANSIT` | `IN_TRANSIT` |
| Mark box 2 missing | unchanged | `EXCEPTION`, still last seen at A' | `PICKUP` stop at A' `COMPLETED` because every expected item is now handled. Box 2 is no longer expected. | Leg 2 stays `IN_TRANSIT` | `EXCEPTION` |
| Scan in box 1 at B' | `AT_DOCK` at B' | `EXCEPTION` | `DROPOFF` stop at B' `COMPLETED`, leg 2 route `COMPLETED` | Leg 2 `COMPLETED` | `EXCEPTION` |
| Scan out box 1 at B' | `IN_TRANSIT` on leg 3 | `EXCEPTION` | Leg 3 route `IN_PROGRESS`, `PICKUP` stop at B' `COMPLETED` | Leg 3 `IN_TRANSIT` | `EXCEPTION` |
| Confirm delivery | `DELIVERED` at store B | `EXCEPTION` | `DROPOFF` stop at the store `COMPLETED`, leg 3 route `COMPLETED` | Leg 3 `COMPLETED` | `EXCEPTION` |

If box 2 had also been delivered, the root at the last row would be `COMPLETED`.

If box 2 is found again at A' before the row "Scan out box 1 at A'" (§4.8), it becomes `AT_DOCK` at A' again, a new scan-out pair and photo pair is created for it on the leg 2 route, and the root leaves `EXCEPTION` when no other item is `EXCEPTION`.

## 8. RabbitMQ

One exchange and one queue carry a dock action to the modules. Excel booking uses two more queues on the same exchange, `crossdock.booking` and `crossdock.planning`. The dock consumer does not read them ([`business-workflows.md` §4.5](./business-workflows.md#45-bulk-booking-from-excel)).

| Name | Kind | Durable | What it does |
| --- | --- | --- | --- |
| `crossdock.events` | topic exchange | yes | Receives every event. A request publishes here. No consumer binds to the exchange directly. |
| `crossdock.item-handled` | queue | yes | Bound to `dock.item.handled`. One consumer, `ItemHandledConsumer` in `dock-tasks`, prefetch 1. Runs the three steps of §3. Acks only after all three succeeded. |
| `crossdock.dlx` | direct exchange | yes | Dead-letter exchange of `crossdock.item-handled`, `crossdock.booking`, and `crossdock.planning`. |
| `crossdock.item-handled.dlq` | queue | yes | Bound to `crossdock.dlx` with routing key `crossdock.item-handled.failed`. No consumer. A person inspects messages that failed 3 times. |

`dock.item.handled` is published when an action is complete (§3): by the scan or photo request that completes the second task of a pair, by the missing request, by the found request, and by the pickup and delivery requests. Nothing else is published. Message body, JSON, ids only:

```json
{
  "eventId": "01ARZ3NDEKTSV4RRFFQ69G5FAW",
  "occurredAt": "2026-11-13T07:30:01.000Z",
  "completedAt": "2026-11-13T07:30:00.000Z",
  "action": "SCAN_INBOUND",
  "taskId": "01M4GVJ9TMCR0DTRTXG3JHTPHW",
  "itemId": "01M4GVJ9TMCR0DTRTXG3JHTPHV",
  "routeId": "01M4GVJ9TMCR0DTRTXG3JHTPHS",
  "locationId": "01M4GVJ9TMCR0DTRTXG3JHTPHT",
  "legId": "01M4GVJ9TMCR0DTRTXG3JHTPHX"
}
```

The ids above are examples of the shape only.

`action` is `SCAN_INBOUND`, `SCAN_OUTBOUND`, `MANUAL_PICKUP`, `MANUAL_DELIVERY`, `MISSING`, or `FOUND`. `taskId` is the task that decided the action: the scan task of a pair, or the `EXCEPTION` task (for `MISSING` and for `FOUND`); it is `null` for `MANUAL_PICKUP` and `MANUAL_DELIVERY`, which write no task. `legId` is the leg (child shipment) of that task. The booking is not in the message: it is `Item.shipmentId`. `eventId` is a new ULID for the log line. It is not stored in a collection. No step needs it to be idempotent.

**Two times.** `occurredAt` is when the message was published; a message published again after a crash has a later one. `completedAt` is when the action was completed: for a scan and its photo the later of the two `completedAt` of the tasks, for a missing or a found request the time that request wrote on the `EXCEPTION` task (`foundAt` for found), and for a pickup or a delivery the time it was confirmed. Every status change the consumer makes is logged with `completedAt` (and `actualWindow` uses it), never with the time the message is processed. So a message that waits in a blocked queue, or is published again, still gives the real time in every `statusChangeLog`, and a log entry that arrives late is put in its place by time ([`schema-design.md` §2](./schema-design.md#status-change-log--utilsstatus-logutilts)). A message queued before `completedAt` existed has none; its `occurredAt` stands in.

Retry and dead letter exist once, in `RabbitMqService.consume`: a failing consumer publishes the body again with the header `x-retry` increased by 1, to the same routing key. After the third failure the body goes to `crossdock.dlx` with the `failed` routing key, and the original message is acked. It is never requeued forever. A booking or planning consumer may add its own step after the last failure (§4.5 of the business workflows).

**Running a message twice.** Every step sets values or moves a status forward, so a second run writes the same result. A message can run twice in three ways: a retry after a step failed, a scan or photo request that is repeated, and two requests that finish the two tasks of a pair at the same moment (each loads the pair, sees it complete, and publishes). The next pair is created only when no task with the same `itemId`, `routeId`, `locationId`, leg, and `type` exists in any status, other than tasks closed by "mark missing" (§5), so it is created once. The item step ignores a message whose action the item is already past (§4.7), and the route and shipment steps only move forward, so the second run is harmless.

**Recovery after a crash.** A task is saved before its message is published, and MongoDB and RabbitMQ cannot be written in one step. If the publish fails while the API runs, the request answers `503` and the operator may repeat it. If the process stops between the two writes, nobody sees an error, and the item, route and shipment would never change. The data itself says what is owed, so no second record is kept:

- After the broker confirms a message, the deciding tasks get `publishedAt` (a scan and its photo, or the `EXCEPTION` task). A new task has `publishedAt: null`. A `COMPLETED` scan with its `COMPLETED` photo, or a `COMPLETED` `EXCEPTION` task, that still has `publishedAt: null` is an action that was never published. The found request sets `publishedAt` back to `null` on the missing task in the same write that records `foundAt`, so the `FOUND` event is owed until it is published.
- A pickup or a delivery at a store writes no task. The stop is noted instead (`RouteStop.confirmPendingAt`, set before the first publish and cleared after the last), so a stop that keeps its note is owed.
- `DockTasksService.republishUnpublished()` publishes what is owed again. It runs **once at startup**, after the broker is connected. There is no timer and no polling. It skips an action completed less than 30 seconds ago, which may still be a request in progress. For a scan and its photo it runs the same step as the request: it creates the next pair when missing (the crash may have come before it was made) and publishes. A failure is logged and left for the next start; it never stops the application.
- Repeating is safe: the next pair is created only when it does not exist, and the consumer ignores an action the item is already past (see "Running a message twice").

Limits. `RabbitMqService` connects once at startup and does not reconnect: after the broker was down, the API is restarted, and that start is the recovery. Tasks written before `publishedAt` existed have no value and are never republished. Two API instances starting together could both publish the same action; that is harmless for the reason above. A publish that fails while the API keeps running is not retried by itself: the operator's repeat, or the next start, does it.

The connection string comes from `RABBITMQ_URL`. There is no default that hides a missing variable: if the variable is absent (or the broker cannot be reached at startup), the process starts and the dock actions that publish answer `503` with a message that names `RABBITMQ_URL`, before they write anything. The barcode assign does not publish, so it does not check the broker. A single booking, login, and the read APIs do not need the broker. The Excel upload does, and it answers `503` before it stores a batch when the broker is down.

The broker is part of local infrastructure: RabbitMQ on `127.0.0.1:5673`, management UI at `http://localhost:15673` (guest / guest). `RABBITMQ_URL` is `amqp://guest:guest@localhost:5673`. When the variable is set, the API connects at startup and declares the exchanges `crossdock.events` and `crossdock.dlx`, the queue `crossdock.item-handled` with its dead-letter queue (dead-letter exchange `crossdock.dlx`, dead-letter routing key `crossdock.item-handled.failed`), and the binding, all durable. The same service also declares `crossdock.booking`, `crossdock.booking.dlq`, `crossdock.planning`, and `crossdock.planning.dlq` for bulk booking. `RabbitMqService`, in the `messaging` module, is the only place that declares them. A single booking does not publish `shipment.booked`. Earlier versions of this flow used the queues `crossdock.rollup`, `crossdock.dock-tasks`, `crossdock.items`, `crossdock.routes`, and `crossdock.shipment-status` (and their dead-letter queues); they no longer exist, and a developer who has them in a local broker deletes them in the management UI.

## 9. What this flow does not do

- It does not scan at the store. Pickup and delivery are the two manual confirmations.
- It does not create tasks at booking time.
- It does not move a missed item onto another route by itself, and it does not find an item again by itself: the operator records it (§4.8), at a dock only.
- It does not change `driverName` or `vehiclePlate`. A request does not write the route; `RoutesService` writes it when the consumer runs. Assigning a barcode writes only the Item.
- It does not stop a scan, a photo, a missing item or a confirm because a stop or a route is `FAILED`.
- It does not accept a barcode on a booking, and it does not replace a barcode that is already set.
- It does not accept an anonymous caller. Every dock action requires a token with a dock role, and `performedBy` is the caller's id. Only a route's `createdBy`, written at booking, is still the placeholder ULID.
- It does not store a photo on the scan task, and it does not use an object store. A `PHOTO` task stores `metadata.podPath` as a local path (§4.6).
- It does not change the item, create the next pair, or publish when only one task of a pair is done.
- It does not let a module write another module's collection. The `dock-tasks` module writes `dock_tasks`; items, routes, and shipments are written only by their own services (§3).
- It does not store the printed label. The label is drawn in the browser from the barcode and the item fields.
- It does not add a collection for events, photos, or queues.
- It does not poll for missed work. After a crash it publishes what the tasks say is still owed once, at startup (§8, Recovery after a crash). Older tasks without `publishedAt` are not republished.
- It does not add a queue or a consumer per module. One message, one consumer, three service calls.

## 10. Notes for an implementing agent

- Put the dock actions in the dock-tasks module, with the one function that finishes every action (check the pair, create the next pair, publish). Put the one consumer, `ItemHandledConsumer`, next to them; it calls `ItemsService`, `RoutesService`, and `ShipmentStatusService`. Put `RabbitMqService`, the queue and routing-key names, and the event type in the `messaging` module. Do not add a generic event bus, a repository layer, or a task factory.
- The scan request returns after it completed the scan task and, when the pair is complete, created the next pair and attempted the publish. The photo request returns after the file was stored, the `PHOTO` task was completed, and the same check ran. The assign request returns after `ItemsService` and `RoutesService` stored the code and publishes nothing. None of them updates an item, a route, or a shipment.
- Reject a scan whose task is not a `PENDING` scan task, or whose barcode is not the barcode of the task's own item. Reject a photo unless its task is a `PHOTO` task. A `COMPLETED` scan or photo task is accepted and only checks the pair again.
- Reject confirm unless the stop `(routeId, locationId, type)` exists and its location is a store. Reject a pickup unless the route is `PLANNED`. Reject a delivery unless every expected item of that stop's legs is `IN_TRANSIT` on its leg.
- Keep Swagger on the new endpoints, and add the tests around the tables in §4 and §6: one item does not complete a stop that has other legs; a missing item lets the other items leave; the root becomes `EXCEPTION`; scan then photo and photo then scan commit the same result; a scan or photo repeated, or a message delivered twice, does not create a second pair or move a status backwards; one task of a pair alone changes nothing.
- Update this file if an implementation has to deviate from it.

## 11. Implementation

The backend implements this flow. Each endpoint requires a token (`401` without a valid one) and one of the roles below (`403` otherwise). Beyond the role, a user who is not a `SYS_ADMIN` or `ADMIN` acts only at the docks in their `locationIds` ([`domain-model.md` §4.2](./domain-model.md#42-user)). The check uses the task's `locationId` (barcode, scan, photo), the body's `locationId` (missing, found), or the query's `locationId` (list). Another dock is `403` "You are not assigned to this dock.", answered before anything is written or published. History is `403` for an item that has no task at, and no route stop at, one of the user's docks.

| Endpoint | Roles | Body | Published |
| --- | --- | --- | --- |
| `POST /dock-tasks/confirm` | `SYS_ADMIN` or `ADMIN` (a store is not a dock) | `{ routeId, locationId, type }`, `type` is `PICKUP` or `DROPOFF` | `dock.item.handled` per item. A `PICKUP` stop at a store is picked up (`MANUAL_PICKUP`, §4.1): no task is written and the scan-in and photo pair is created. A `DROPOFF` stop at a store is delivered (`MANUAL_DELIVERY`, §4.5): no task is written. |
| `POST /dock-tasks/barcode` | `SYS_ADMIN`, `DOCK_OPERATOR` | `{ taskId }`, the `PENDING` `SCAN_INBOUND` or `SCAN_OUTBOUND` task | none. Sets `barcode` when the item has none. Returns the existing value otherwise. |
| `POST /dock-tasks/scan` | `SYS_ADMIN`, `DOCK_OPERATOR` | JSON: `taskId`, `barcode`. No photo. | `dock.item.handled` when the `PHOTO` task of the pair is already `COMPLETED` |
| `POST /dock-tasks/photo` | `SYS_ADMIN`, `DOCK_OPERATOR` | multipart: `taskId` (the `PHOTO` task), file `photo` | `dock.item.handled` when the scan task of the pair is already `COMPLETED` |
| `POST /dock-tasks/missing` | `SYS_ADMIN`, `DOCK_MANAGER`, `DOCK_OPERATOR` | `{ routeId, locationId, itemId, note }` | `dock.item.handled` (`MISSING`) |
| `POST /dock-tasks/found` | `SYS_ADMIN`, `DOCK_MANAGER`, `DOCK_OPERATOR` | `{ routeId, locationId, itemId, note? }` | `dock.item.handled` (`FOUND`) |
| `GET /dock-tasks/:id/photo` | `SYS_ADMIN`, `ADMIN`, `DOCK_MANAGER`, `DOCK_OPERATOR` (own docks) | none; returns the image file of a `COMPLETED` `PHOTO` task, `404` if none |
| `GET /dock-tasks/history?itemId=` | `SYS_ADMIN`, `ADMIN`, `DOCK_MANAGER`, `DOCK_OPERATOR` | none; returns the item, its legs, and its events (§12) | none |
| `GET /dock-tasks?locationId=&routeId=` | `SYS_ADMIN`, `ADMIN`, `DOCK_MANAGER`, `DOCK_OPERATOR` | none; returns every task of the route at that Location, `PENDING` and `COMPLETED`, oldest first. There is no `status` parameter (`400` if sent). | none |
| `GET /dock-tasks/stats?locationId=&days=` | `SYS_ADMIN`, `ADMIN`, `DOCK_MANAGER` (own docks) | none; returns the numbers of one dock over the last `days` UTC days (§12). | none |

Assign answers `200` with `{ barcode }`. Confirm, scan, photo, missing, and found answer `201` with `{ completedTasks, pendingTasks }`: `completedTasks` holds the tasks the call completed or created `COMPLETED`, and `pendingTasks` lists the scan and `PHOTO` tasks the call created (after a pickup, or after the call that completed the second task of a pair) and is otherwise empty. The photo answer has no `photo` field: its `PHOTO` task is in `completedTasks`. `GET /dock-tasks` returns, for each task, `task` (with `id`, `type`, and `status`), `itemCode`, `barcode`, `shipmentCode`, `description`, `itemUnit`, `weight`, and `weightUnit`. There is no `scannedAt`. The work page pairs the scan task and the `PHOTO` task of one item (§12). Task numbers come from `MetadataService.nextBusinessCode(DOCK_TASK)`.

**Order of the checks.** A request is validated first (`400` for the body, `404` for an unknown route, task, Location, or item, `409` for a state the action does not accept). A request that publishes checks the broker (`503`) before it writes. The barcode assign does not check the broker. A request that fails a check writes nothing.

**What the code adds to §4.**

- Confirm looks up the stop `(locationId, type)` on the route: an unknown stop is `404`, and a stop whose location is not a `STORE` is `409`. A `PICKUP` stop takes the items of that stop's legs that are still `CREATED`. A retried pickup therefore skips the items it already took, and answers `409` when none is left.
- Assign: the task must be a non-deleted `PENDING` `SCAN_INBOUND` (`404` otherwise). An item that already has `barcode` is returned as it is. An empty one receives `B-<nnnn>-<MMYY>`, which `ItemsService` stores on the Item. The routes read it from there. A duplicate barcode is `409` and the item stays empty. The call publishes nothing.
- Scan: a task that is not a non-deleted `SCAN_INBOUND` or `SCAN_OUTBOUND` is `404`. A barcode that is not the barcode of the task's item is `409`, and an item with no barcode yet is `404`. A task whose item is already `EXCEPTION` is `409`. A `COMPLETED` task is not rejected: it is left as it is and the pair is checked again. The call writes no file and does not change the item.
- Photo (§4.6): the photo is checked first (`400` when it is missing or not a JPEG or PNG, `413` above 10 MB). The call then checks the broker (`503` before any write) and the task (`404` unless it is a non-deleted `PHOTO`). For a `PENDING` task the file is written, then the task is completed; the file is removed again if the update fails. For a `COMPLETED` task no file is written and the pair is checked again.
- Missing: `DOCK_OPERATOR` is allowed, with `SYS_ADMIN` and `DOCK_MANAGER`; a manager or operator only at their own docks. The Location must be a stop of the route and the item must have a row on the route (`404`). An item that is already `EXCEPTION` or `DELIVERED` is `409`. When the item has no open task there, the leg ids follow the stop: a `DROPOFF` stop sets `inboundLegId`, a `PICKUP` stop sets `outboundLegId`.
- Found: the checks are those of §4.8. The Location must be a `CROSS_DOCK` (`409`), the item must have a row on the route (`404`), and the item's latest missing task must be on this route and at this Location (`404`). An item that is not `EXCEPTION` is `409`. A retry after a `503` publishes again.
- History: the item is `404` when it does not exist. The answer is described in §12.
- Delivery answers `409` when an expected item is not `IN_TRANSIT` on its leg yet, and also when the stop has no expected item left.
- If the publish fails after the writes, the request answers `503`. The task is saved; repeating the request publishes (§3, §8).

**How the three services read §4 and §6.** Each works from the message and from its own module's data, so running a message twice writes the same values.

- `ItemsService.applyHandled` sets the item as in §4.7.
- `RoutesService.applyHandled(event, progress)` sets the stop of the event and the route as in §6, from `progress` (built by the consumer from the DockTasks) and the items' `EXCEPTION` state read through `ItemsService`. It writes no row mark. The stops and the route are saved in one `route.save()`.
- `ShipmentStatusService.apply` recomputes every leg of the route `routeId` and the roots of those legs from the items only (read through `ItemsService`), using the item path position of §6. It does not read the route's stops or rows.
- The root follows the table in §6 with one reading of "forward": `IN_TRANSIT` and `AT_DOCK` alternate hop by hop, while `COMPLETED` is never left, `CREATED` is never returned to, and the root leaves `EXCEPTION` only when its last `EXCEPTION` item is found again (§4.8). Each change is logged by the status-log helper.
- A message that names an item, a leg, or a route that is not on the route fails the consumer. It goes through the retry and the dead-letter path of §8.

## 12. Dock desk

A person works at one cross-dock. The route list is how they find a trip. The dock desk is where they handle the goods of that trip at their own dock. The dock list and the work page are built. The work page lists every item still to handle, barcode included, then matches a barcode and takes the photo; when both are done the item is committed. `DOCK_OPERATOR` may scan, photograph, mark missing, and record a missing item as found. This section does not add a collection.

**Which routes belong to a dock.** A route has stops. At location L:

- Inbound: the route has a `DROPOFF` stop at L. The work here is scan in (§4.2).
- Outbound: the route has a `PICKUP` stop at L. The work here is scan out (§4.3).

A route that passes through L may have both stops at L. Confirm pickup and confirm delivery happen at the stores, so they stay on the route page. They are not actions of the dock desk.

The dock desk has no endpoint of its own. It asks `GET /routes` with `stopLocationId=L` and `stopType=DROPOFF` for the inbound routes of the dock L, and `stopType=PICKUP` for its outbound routes. The other filters are the ones of the route list: `status`, `routeNumber`, `page`, `limit`. Sort stays `appointment.from` ascending, then `id`. A Location that is not a cross-dock, or an unknown one, is not an error: the page is empty. Like the rest of `GET /routes`, the list is public.

Each row is a route summary. Beside `id`, `routeNumber`, `status`, `appointment` and `shipmentCount` (`shipmentIds.length`), it has `stops`, ordered by `sequence`. Each stop is `{ sequence, type, locationId, locationName, status, pendingTaskCount }`:

| Stop field | Meaning |
| --- | --- |
| `locationId`, `locationName` | The Location. A missing Location keeps its id and has a null name. |
| `status` | Status of the stop. |
| `pendingTaskCount` | Non-deleted `PENDING` dock tasks of this route at this Location. |

The dock row is derived by the screen from the stop that is at the dock L with the asked type: its `status` and `pendingTaskCount` are the dock's work, and the other stops show where the route goes.

The Locations of the page are loaded with one `find({ id: { $in } })`. The pending counts are loaded with one query grouped by `routeId` and `locationId`, using the index on `routeId`, `locationId`, and `status`. No scan behavior changes.

**Screen.** `/docks` lists `CROSS_DOCK` locations from `GET /locations?type=CROSS_DOCK`. `/docks/:locationId` has two tabs at the top, Inbound and Outbound, and shows one list at a time: the inbound list (`GET /routes?stopLocationId=&stopType=DROPOFF`) or the outbound list (`GET /routes?stopLocationId=&stopType=PICKUP`). A row opens `/docks/:locationId/routes/:routeId?direction=inbound` or `outbound`; this `direction` is only a parameter of the screen's own URL, it tells the work page which stop of the route is the dock, and it is not sent to the API.

The work page is where a dock handles one route. Each call carries the id of the task it works on (`taskId`), not a route and a barcode to be matched to a task. It calls `POST /dock-tasks/barcode`, `POST /dock-tasks/scan`, `POST /dock-tasks/photo`, `POST /dock-tasks/missing`, and `POST /dock-tasks/found`. It does not call pickup or delivery. Confirm pickup and confirm delivery stay on the route detail. Scan-in and scan-out stay on this page. The printed label is produced in the browser and is not uploaded.

- The heading is the route number, the direction, and the status of the stop at the dock.
- The page opens only at a dock that is one of the user's `locationIds` (a `SYS_ADMIN` or `ADMIN` is not limited); any other dock goes back to `/docks`. When the logged-in user is `SYS_ADMIN`, `DOCK_MANAGER`, or `DOCK_OPERATOR`, the page loads `GET /routes/:id` and, once, `GET /dock-tasks` (all statuses together). Anyone else sees the heading and the text that they cannot work this dock. Those requests are not sent.
- `SYS_ADMIN` and `DOCK_OPERATOR` get the **Assign** and **Scan in / Scan out** tiles, the **Photo** tile, the barcode camera, the typed barcode, the photo camera, Bulk scan, and the **Missing** tile. `DOCK_MANAGER` sees the cards, Reprint, the **Missing** tile, and the **Found** button on a missing item (`SYS_ADMIN` and `DOCK_OPERATOR` see Found too); its scan and photo tiles are disabled, and it has no camera or Bulk scan. Pickup and delivery stay off this page.
- Under the heading, one progress line counts the items of this route at this dock: to label, to scan, photo due, done. An item is "to scan" while its scan task is `PENDING`, and "photo due" while its `PHOTO` task is `PENDING`; both can be true at once. "Done" counts finished and missing items. No second progress for shipments.
- **Cards.** The page is a list of shipment cards, one per leg shipment of the route that has an item at this stop, in the order of `shipmentIds`. A card header is a numbered badge (1, 2, …), the shipment code, and the item count. Under it are two label/value lines: **Customer** (the booking's customer name, "–" when unknown) and **Last stop** (the name and province of the booking's final drop-off store, "–" when unknown). `GET /routes/:id` gives both on each shipment: `customerName` and `lastStop` `{ id, name, address }`. A thin rule separates the header from the item rows. No ULID is shown.
- **Item rows.** Each row is one item: its code in bold, a muted line with description, unit, and weight, the barcode in a monospace font with a small **Reprint** link when it has one (no API call), and three square tiles. The tiles sit on the right of the row from 640px up and in a three-column grid under the item text below that. A row is the pair of one item: its scan task and its `PHOTO` task, found in `GET /dock-tasks` by the same `itemId`.
- **Tiles.** Each tile has a caption above it and an icon in it. A tile to do has a dashed border and a red dot. A tile that is done has a solid green border and a check, has no dot, and is disabled. The size of a tile does not change with its state, and it is at least 56px high.
  - The first tile is **Scan in** (inbound) or **Scan out** (outbound), and it is **Assign** while an item has no barcode yet, inbound or outbound. It is done when the scan task is `COMPLETED`.
  - The second tile is **Photo**. It is done when the `PHOTO` task is `COMPLETED`.
  - The third tile is **Missing**. It has no done state.
  - The scan and photo tiles are independent: both are live at any time for a user who may scan, and either order finishes the item. The API accepts either order.
- **Assign** sends `POST /dock-tasks/barcode` with the scan task's id, shows the barcode on the row, prints the label, and then sends `POST /dock-tasks/scan` with the new barcode for the same task. No scanner opens, because the operator already picked this item. From then on the first tile is **Scan in** or **Scan out**. **Scan in / Scan out** opens the scanner for that item only and sends `{ taskId, barcode }` with the scan task's id. **Photo** opens the photo camera for that item and sends the `PHOTO` task's id. The label is unchanged: item code, a Code 128 of the barcode, the barcode text, description, unit, weight, shipment code, and route number. Nothing runs until a tile is pressed.
- **Not arrived** items, outbound only, are rows in the same card, marked "Not arrived". Their scan, photo, and **Missing** tiles are disabled and have no dot: the dock has not received the item, so it cannot report it lost. A loss on the way is marked on the inbound page of the route that brings the item, when that truck arrives (§4.4). They still block departure (§4.3). An inbound page has none.
- A **finished** item (both tasks `COMPLETED`) stays in its card with both tiles checked, muted text, and a "Scanned" badge. A **missing** item stays in its card as a muted row with a red "Missing" badge and no tiles; when it was marked missing at this stop and the user is `SYS_ADMIN` or `DOCK_OPERATOR`, the row has a **Found** button (the item is `EXCEPTION` and has a missing task at this stop). The page does not keep a separate done list.
- The scanner is closed until a scan starts. When it is open it is the first block under the heading, full width of the page, before the cards. The video and the photo preview use the full width (`max-width` is not 480px on this page). **Can't scan** sits on that block and replaces the video with one text field. **Done** closes the scanner. One camera runs at a time. Leaving the page stops every track.
- **Scan in / Scan out** accepts only that row's barcode. **Bulk scan** is a bar fixed to the bottom of the page, labeled "Bulk scan in" or "Bulk scan out", shown only when some row has a `PENDING` scan task and a barcode, and the user may scan. It opens the same full-width scanner and leaves it open. Each code is matched only to such a row of this route. A match sends `POST /dock-tasks/scan` with the id of that item's scan task and checks that row's first tile. Any other code shows "Not on this route" and does not write. The same code within one second is ignored. Bulk scan does not assign a barcode and does not take a photo.
- `201` from a scan checks the first tile and does not reload stop status on its own. `401`, `403`, `400`, `404`, `409`, and `503` leave the cards as they were and show the error on the scanner. After an error the camera stays closed until **Scan again**, except during bulk scan, where it stays open so the next item can be read.
- **Photo** uses the same top block. There is no **Skip**. The shutter makes an `image/jpeg` blob. The preview offers **Retake** and **Save**. Save sends `POST /dock-tasks/photo` with the `PHOTO` task's id. `201` completes only that task and checks the **Photo** tile. When that finishes the item, the request has already created the next pair, and the `201` lists it in `pendingTasks`; the page also reloads `GET /dock-tasks`, so the next pair shows even if the answer is ignored. The statuses come from the consumer a moment later: the reload that follows a `201` that finishes an item, or marks missing, repeats every 500 ms, at most six times, and refreshes `GET /dock-tasks` as well as the stop status; it stops when the stop status changes. The page does not write a status itself.
- **Missing** opens one note inside that row. One note is open at a time. Save sends `POST /dock-tasks/missing`. The note is required. `201` turns the row into a "Missing" row and reloads the same way. An item with no barcode can still be marked missing. A finished item cannot.
- **Found** sends `POST /dock-tasks/found` with `{ routeId, locationId, itemId }` and then reloads `GET /dock-tasks` and the stop status the same way as after a missing item. The row becomes a normal row again, with the new scan and photo tiles of the next pair (§4.8). An error is shown in the page's error banner. It is not offered at a store, which has no dock desk.
- **Item modal.** One modal (`ItemModal`, placed once in the app shell) shows the history of one item. Clicking an item code in the route detail, the booking detail, or the dock work rows opens it over the current page; there is no item URL and no page to go back from. It closes with the × button, a click outside, or Escape. Every fact is one line of text, so it fits a phone. It calls `GET /dock-tasks/history?itemId=`. The answer has `item` (code, barcode, description, unit, weight, `status`, `currentLocation`, `currentLegId`, `shipmentId`, `shipmentCode`), `legs` (the legs that carry the item, in path order, each with its code, status, route, and two ends) and `events`, oldest first. The modal shows the item, the legs with a link to each route, and the timeline of events. An event has `at`, `type`, `location`, `routeId`, `routeNumber`, `legCode`, `performedBy`, and `note`. The types are `PICKED_UP`, `SCANNED_IN`, `SCANNED_OUT`, `PHOTO`, `MISSING`, `FOUND`, and `DELIVERED`. The events are read, not stored: the `COMPLETED` DockTasks of the item (a scan, a photo that was not closed by missing, a missing task, and a `FOUND` event from `metadata.foundAt` of a resolved missing task), and, for pickup and delivery which write no task, the `completed` entry of the `statusChangeLog` of each store stop that carries one of the item's legs. The modal has no action of its own.

**Statistics.** `GET /dock-tasks/stats?locationId=&days=` returns three views of one dock over the last `days` UTC days (default 14, at most 90, today included). It only reads; no status and no event changes. A `DOCK_OPERATOR` may not call it, and a `DOCK_MANAGER` only for their own docks (`403` otherwise).

- `daily`: one entry per UTC day, oldest first, zeros included: `scannedIn` and `scannedOut` are the `COMPLETED` `SCAN_INBOUND` and `SCAN_OUTBOUND` tasks of the dock by `completedAt`. The scan and photo tasks that "mark missing" closes (`metadata.reason` is `MISSING`) are not scans and are left out.
- `handling`: for the stops of this dock that became `COMPLETED` in the period, the minutes from the first `PROCESSING` entry to the `COMPLETED` entry of the stop's `statusChangeLog`: `stops` (how many were measured), `averageMinutes` and `longestMinutes`, one decimal, `null` when no stop counts. A stop with one item goes from `PENDING` straight to `COMPLETED`, has no `PROCESSING` entry, and is not counted.
- `losses`: `missing` is the number of `MISSING` exception tasks created at the dock in the period, `found` how many of those were found again, and `stillMissing` the items missing at the dock now, whenever they were lost: the item is `EXCEPTION` and the dock holds its latest loss (§4.8).

The screen is `/docks/:locationId/stats`, with a link from the dock page for `SYS_ADMIN`, `ADMIN` and `DOCK_MANAGER`. It has a period picker (7, 14, 30 or 90 days), a bar chart of the scans per day (in and out), and the numbers of `handling` and `losses`. Comparing the appointment with the actual time (lateness) is not part of it.
