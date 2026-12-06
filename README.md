# Nearest Location Finder

Find the nearest of your stores, offices, depots or clinics for every customer on your list, by road or in a
straight line. Customers and locations can be addresses or points (latitude,longitude), anywhere in the world. Each
customer gets its nearest location with the distance and the travel time. Run the Actor and download the results as
a spreadsheet, CSV or JSON.

Use it to send each order to the closest warehouse, give every lead to the nearest branch, plan which store serves
which customers, or check how far your customers travel to reach you.

Made by [Geloky](https://geloky.com), the batch geocoder for spreadsheets.

## How it matches

By car or on foot, every location is measured in a straight line first, and the 3 closest are then measured by road:
the nearest by road wins, so a store across a river doesn't beat the one down the street. In a straight line, the
nearest as the crow flies wins.

## What you get

For each customer:

- `nearest`: the name of its nearest location, and `nearest_place`: the address found for it, or its point
- `distance` in miles or km, by road (or in a straight line), and `minutes`: the travel time
- `straight_line`: the distance as the crow flies, and `by_road`: whether `distance` was measured by road
- `address`: the address found for the customer, or its point when you gave a point
- the points of both: `latitude`, `longitude`, `nearest_latitude` and `nearest_longitude`

## Input

```json
{
    "customers": ["1060 W Addison St, Chicago, IL 60613", "41.8789,-87.6359"],
    "locations": [
        "Loop | 41.8827,-87.6233",
        "Lincoln Park | 41.9214,-87.6513",
        "Hyde Park | 41.7943,-87.5907",
        "Magnificent Mile | 875 N Michigan Ave, Chicago, IL 60611"
    ],
    "travelMode": "car",
    "route": "fastest",
    "units": "mi"
}
```

- `customers`: one per line, an address or a point.
- `locations`: up to 500, one per line: a name, `|`, then an address or a point. Without a name, the place names
  itself.
- `travelMode`: `car`, `walk`, or `straight` for a straight line, with no travel time.
- `route`: `fastest` or `shortest`.
- `units`: `mi` or `km`.

## Output

One row per customer, in the order given:

```json
{
    "input": "1060 W Addison St, Chicago, IL 60613",
    "found": true,
    "address": "1060 W Addison St, Chicago, Illinois, 60613",
    "latitude": 41.94763798823,
    "longitude": -87.65638144112,
    "nearest": "Lincoln Park",
    "nearest_place": "41.9214,-87.6513",
    "nearest_latitude": 41.9214,
    "nearest_longitude": -87.6513,
    "distance": 1.981,
    "minutes": 11.58,
    "straight_line": 1.83,
    "by_road": true,
    "units": "mi",
    "mode": "car",
    "route": "fastest"
}
```

A customer that isn't found gets one row with `found: false` and an `error`. A customer that no road leads to is
matched in a straight line, with a `note` saying so.

## Price

**$1.25 per 1,000 lookups**, and $0.00005 each time a run starts:

- each customer matched by road: one lookup for each location measured by road, 3 at most (fewer when you have
  fewer locations)
- each customer matched in a straight line: 1 lookup
- each address found, a customer's or a location's: 1 lookup more. A location's address is found once a run, however
  many customers you have.

The example above costs 8 lookups, $0.01: two customers by road (3 each), one customer's address and one location's.
A customer that isn't found costs nothing.

Set a maximum cost per run in Apify, and the run stops before it. On Apify's free plan, a run matches the first 100
customers.

## Tips

- Write each address on one line, with its city and its state or country: `1060 W Addison St, Chicago, IL` finds
  more than `1060 W Addison St`.
- Points are latitude first: `41.8789,-87.6359`. Points cost less than addresses: nothing to find.
- Name your locations (`Loop | 41.8827,-87.6233`) to see which one each customer gets.
- AI agents can run this Actor as a tool through Apify's MCP server.

## More from Geloky

- The nearest location for a whole Excel or CSV file: [geloky.com/distance/nearest-location](https://geloky.com/distance/nearest-location).
- The Geloky API and MCP server for your own code and AI assistants: [geloky.com/help-api](https://geloky.com/help-api).
- Geloky's other Actors: [Batch Geocoder](https://apify.com/geloky/batch-geocoder),
  [Distance Calculator](https://apify.com/geloky/distance-calculator),
  [Distance Matrix](https://apify.com/geloky/distance-matrix),
  [US ZIP Code, County & City Lookup](https://apify.com/geloky/us-zip-code-county-city-lookup) and
  [ZIP Codes Within Radius](https://apify.com/geloky/zip-codes-within-radius).
- Questions or a problem: [hello@geloky.com](mailto:hello@geloky.com).
