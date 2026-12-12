import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { createRouter, RouterProvider } from "@tanstack/react-router"
import { StrictMode } from "react"
import { createRoot } from "react-dom/client"

import { StatusMetaProvider } from "@/components/status-meta"

import { routeTree } from "./routeTree.gen"

import "./styles.css"

const router = createRouter({ routeTree })

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router
  }
}

const queryClient = new QueryClient()

const rootEl = document.querySelector("#root")

if (rootEl) {
  createRoot(rootEl).render(
    <StrictMode>
      <QueryClientProvider client={queryClient}>
        <StatusMetaProvider>
          <RouterProvider router={router} />
        </StatusMetaProvider>
      </QueryClientProvider>
    </StrictMode>,
  )
}
