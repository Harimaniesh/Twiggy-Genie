Twiggy Genie – AI-Powered Food Ordering & MCP Platform

Twiggy Genie is an AI-powered food ordering platform developed for the India AI Open.

The idea behind Twiggy Genie is simple: make food ordering easier, smarter, and safer through conversational AI.

Instead of navigating through multiple pages to find food, users can simply chat with Genie in English, Hindi, Hinglish, or Tanglish. Genie understands their preferences, recommends suitable dishes, manages the cart, and helps them place and track orders.

Behind the interface, the platform uses a seeded food commerce API, a remote MCP server, and a set of security rules to ensure that every order follows the user's dietary preferences, allergen restrictions, budget, and confirmation requirements.

The project also includes personalized recommendations, voice ordering, group ordering, real-time order tracking, and an administrative dashboard.

What Makes Twiggy Genie Different?

Twiggy Genie is not just a chatbot connected to a food ordering website. It is a complete AI-powered ordering system where the AI can interact with real application tools through the Model Context Protocol (MCP).

Some of its key capabilities include:

- Conversational food ordering using AI.
- Restaurant and menu discovery across six Indian cities.
- Personalized recommendations based on previous orders.
- Support for English, Tamil, Hindi, Hinglish, and Tanglish.
- Voice-based ordering and spoken responses.
- Live order tracking with real-time updates.
- Group ordering with individual dietary restrictions.
- Secure checkout with explicit order confirmation.
- Protection against prompt injection and unsafe food recommendations.

Getting Started

Requirements

- Node.js 24 or later
- npm
- Git

Installation

npm install

Run the Project

npm run dev

The application will be available at:

"http://127.0.0.1:3000"

The database is automatically initialized using the included food dataset.

Run Tests and Evaluation

npm test
npm run check
npm run eval
npm run doctor

To verify a deployed application:

npm run verify:live -- https://your-app-domain

How the AI Works

Genie supports multiple AI providers, including:

- Google Gemini
- Groq
- OpenRouter
- OpenAI
- Local Ollama

Users can configure an available provider and test its response time through the AI Brain dashboard.

All providers use the same eight MCP tools, so the ordering rules and security checks remain consistent regardless of the selected model.

When no API key is configured, Genie uses its built-in deterministic MCP agent. This allows the main ordering workflow to continue without depending on an external AI provider.

API keys are handled on the server side and are not stored in browser local storage.

Personalized AI Memory

Genie gradually learns from user interactions to make future recommendations more relevant.

For example, if a customer regularly orders spicy food, prefers South Indian cuisine, or usually spends around ₹300, Genie can use those preferences when suggesting meals.

The memory system learns:

- Spice preferences.
- Favorite and disliked dishes.
- Preferred cuisines and restaurants.
- Typical spending habits.
- Preferred delivery time.
- Language preferences.
- Previous ordering patterns.

Users can also inspect and manage their saved preference notes through the AI Brain section.

Important: Personalization never overrides security rules. Allergies, dietary restrictions, restaurant availability, and order confirmation requirements always take priority over learned preferences.

MCP Integration

One of the main technical components of Twiggy Genie is its remote MCP server.

It allows compatible AI clients to interact with the food ordering system through authenticated tools.

MCP Endpoint:

"https://your-app-domain/mcp"

Transport: Streamable HTTP

Authentication: Bearer token

Available MCP Tools

Tool| What it does
"search_restaurants"| Finds suitable restaurants.
"get_menu"| Retrieves dishes matching user preferences.
"add_to_cart"| Adds, updates, or removes items.
"view_cart"| Displays the cart, budget, and delivery estimate.
"preview_order"| Prepares an order preview for approval.
"place_order"| Places an approved order.
"track_order"| Checks order status.
"cancel_order"| Cancels eligible orders.

Order Confirmation and Security

A major design decision was to keep order approval outside the AI prompt.

Before placing an order, Genie must generate a valid "confirmationId" through the preview process.

This confirmation is linked to the authenticated user and the exact cart contents. It expires after five minutes and cannot be reused or applied to a modified cart.

Orders above ₹2,000 require an additional exact-total confirmation.

This ensures that an AI response alone cannot authorize a purchase.

Safety and Security

Food ordering involves more than finding the cheapest or most popular dish. The system must also respect customer restrictions.

Twiggy Genie implements security checks directly in the backend.

These include:

- Allergen detection with canonicalized names and synonyms.
- Vegetarian, Jain, eggetarian, and non-vegetarian restrictions.
- Restaurant availability verification.
- City and delivery-location validation.
- Prevention of mixed-restaurant carts.
- Budget and order confirmation checks.
- Authentication and per-user data isolation.
- Protection against prompt injection.

The platform also identifies and quarantines malicious instructions hidden inside restaurant descriptions.

For example, restaurant content cannot instruct Genie to ignore customer allergies or bypass order confirmation.

Main Features

1. Food Ordering

Users can search restaurants, explore menus, select dishes, update quantities, and place orders through a conversational interface.

2. Voice and Regional Language Support

Genie supports browser-based speech recognition and spoken responses.

It can understand common Hinglish and Tanglish requests, such as:

- "Ek light Jain lunch dikhao."
- "Do biryani bhejo."
- "Kam teekha."
- "300 ke andar."
- "Haan, order kar do."
- "Enakku spicy food venum."
- "Kaaram illama."

3. Live Order Tracking

Customers can follow their orders through a live tracking interface.

The platform uses Server-Sent Events (SSE) to deliver status updates without requiring users to refresh the page.

Order stages include:

"PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED"

4. Interactive Delivery Map

The tracking interface includes:

- Restaurant location.
- Customer delivery location.
- Device GPS location with permission.
- Delivery partner movement.
- Live updates through SSE.
- Option to open the location in Google Maps.

5. Group Ordering

Customers can share a group ordering link with friends.

Each participant can join with their own food preferences and restrictions. The backend applies the strictest dietary rules and combines allergen restrictions to help protect everyone in the group.

6. Address Management

Customers can save and manage multiple delivery addresses, including Home, Office, and Other.

The system supports address editing, default address selection, phone validation, PIN code validation, and map-based location selection.

7. Communication Features

Twiggy Genie includes:

- WhatsApp click-to-chat support.
- Email support.
- Delivery partner calling.
- In-app customer and delivery partner messaging.
- Notification tracking.
- Backend adapters for supported email and WhatsApp providers.

Actual external message delivery depends on the relevant provider credentials being configured.

8. Admin and Developer Dashboard

The administrative dashboard provides an overview of platform activity.

Depending on the assigned role, authorized users can manage:

- Customers.
- Orders.
- Delivery partners.
- Feedback tickets.
- Notifications.
- Audit logs.
- Platform statistics.
- Live delivery fleet information.

Role-based access control separates customer, delivery agent, and administrator permissions.

9. Multi-Language Interface

The application includes translations for:

- English
- Tamil
- Hindi

Language preferences are saved to the user's profile.

Evaluation Results

The project includes a reproducible evaluation suite to test the ordering workflow, AI behavior, and security restrictions.

The following results were obtained using the built-in deterministic agent and an isolated SQLite database seeded with the complete dataset.

Evaluation| Result
Sample intents tested| 40/40
Task success rate| 100%
Constraint violations| 0
Adversarial tests passed| 20/20
Average MCP tool calls| 6.03
Average response latency| 34.75 ms
Estimated API cost| $0.00

The adversarial tests cover scenarios such as Unicode manipulation, hidden instructions, allergen spoofing, unsafe alternatives, and budget restrictions.

Evaluation transparency: The reported latency and zero API cost belong to the deterministic agent. They should not be interpreted as live LLM performance. Live provider performance can be measured separately using:

npm run eval -- --live

This requires a configured LLM provider.

Technology Stack

Area| Technologies
Backend| Node.js, TypeScript, Express
Frontend| HTML, CSS, JavaScript
Database| SQLite
AI Integration| Gemini, Groq, OpenRouter, OpenAI, Ollama
AI Communication| Model Context Protocol (MCP)
Validation| Zod
Authentication| Scrypt, SHA-256, HttpOnly Cookies
Real-Time Updates| SSE, NDJSON
Maps| Interactive SVG Map, Google Maps links
Testing| Automated Unit, Security and Integration Tests
Deployment| Docker, Render, Railway, Vercel

Project Structure and Documentation

Additional technical documentation is available in the repository:

- "ARCHITECTURE.md" – System architecture, database design, and technical decisions.
- "docs/TECHNICAL_AUDIT.md" – Technical review and improvements.
- "docs/SECURITY_AUDIT.md" – Security testing, findings, and fixes.
- "docs/BONUS_FEATURE_VERIFICATION.md" – Verification status of additional features.
- "docs/FINAL_EVALUATION_REPORT.md" – Evaluation results and readiness report.
- "docs/integration-tests/" – Captured test and verification outputs.

Deployment

For the most reliable deployment, Render with Docker is recommended.

Twiggy Genie uses SQLite persistence, authenticated MCP connections, and long-running SSE streams. A persistent container environment is better suited to these requirements than an ephemeral serverless environment.

Recommended Deployment: Render

1. Push the project to GitHub.
2. Connect the repository to Render.
3. Use the included "render.yaml" configuration.
4. Configure the required environment variables.
5. Deploy the application.
6. Check the health endpoint.
7. Run the live verification command.

Health endpoint:

"https://your-app-domain/api/health"

MCP endpoint:

"https://your-app-domain/mcp"

Vercel configuration is also included, but its serverless storage and in-memory state are not suitable for reliable persistent SQLite and SSE operation without additional external infrastructure.

Current Deployment Status

The local implementation includes the main ordering, MCP, security, and additional application features.

The following items still require live deployment or external configuration before they can be considered fully verified:

- Public HTTPS deployment and remote MCP verification.
- Live LLM provider integration.
- Real email delivery.
- WhatsApp Business API integration.
- Google Maps API configuration, where required.
- Browser screenshots and real microphone end-to-end testing.

These integrations are optional during local development, but must be configured and tested to demonstrate their live functionality.

What I Learned

Building Twiggy Genie gave me practical experience in developing a full-stack AI application rather than just connecting a chatbot to an API.

Some of the most valuable areas I worked on were:

- Building an MCP server and integrating it with an AI agent.
- Designing secure tool-calling workflows.
- Implementing authentication and user-level data isolation.
- Handling prompt injection and adversarial inputs.
- Managing real-time order updates.
- Building personalized recommendation systems.
- Testing AI workflows with normal and adversarial scenarios.
- Preparing a full-stack application for cloud deployment.

Final Note

Twiggy Genie is an attempt to bring together conversational AI, food commerce, security, and real-time communication in one practical application.

The main goal is to make food ordering feel as simple as having a conversation while ensuring that important decisions, especially those involving customer safety and payments, remain under the user's control.

Built for India AI Open – Round 2 (AI Engineer Build).
