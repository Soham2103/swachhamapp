/**
 * The Privacy Policy and the Terms & Conditions, as application content.
 *
 * BOTH DOCUMENTS WERE REWRITTEN FOR THE APP on 11 October 2026 (see the
 * notes on PRIVACY_POLICY and TERMS_AND_CONDITIONS below). They keep the
 * section structure of the original company documents; the paragraphs below
 * describe that original source.
 *
 * SOURCE. Both documents were originally transcribed verbatim from Swachham's own Word
 * document ("SOFT WARE MP SIR TYPING.docx"). This is legal text: every word
 * below is the word from that file. Nothing here is written, summarised,
 * paraphrased or corrected -- the source's own spellings, capitalisation and
 * punctuation are kept as they are, because changing them changes what the
 * company has undertaken.
 *
 * The document contains two parts, and they map one-to-one onto the two
 * screens: the "TERMS & CONDITIONS" part (Terms of Service through Section 24,
 * including its own PRIVACY: and PROMOTIONS subsections) and the standalone
 * "Privacy Policy" part that follows it. Where the two overlap, the overlap is
 * the source's; removing it would be editing the document.
 *
 * TO UPDATE. Re-transcribe from the new source document, keeping its order and
 * its wording: a `heading` per titled or numbered section, a `subheading` for a
 * nested clause, a `paragraph` per paragraph, a `bullet` per bulleted item.
 * Set `lastUpdated` if the source carries a revision date -- this one does not.
 *
 * The renderer (`screens/legal/LegalDocumentScreen`) owns all layout, so
 * nothing here needs to concern itself with spacing or type.
 */

export type LegalBlock =
  | { type: 'heading'; text: string }
  /** A smaller heading beneath a `heading`, for nested clauses. */
  | { type: 'subheading'; text: string }
  | { type: 'paragraph'; text: string }
  | { type: 'bullet'; text: string };

export interface LegalDocument {
  /** Shown in the header, e.g. "Privacy Policy". */
  title: string;
  /** The revision date printed on the source document, when it has one. */
  lastUpdated?: string;
  blocks: LegalBlock[];
}

/**
 * PRIVACY POLICY — FOR THE APP.
 *
 * Rewritten on 11 October 2026 to describe the Swachham APP rather than the
 * swachham.co.in website. The section headings and order are the same as the
 * company's original policy; the content now states what the app actually
 * collects and does, and it must stay in step with the Google Play Data
 * safety form. Re-run `node web/build-legal-pages.js` after any change so the
 * hosted copy matches.
 */
export const PRIVACY_POLICY: LegalDocument = {
  title: 'Privacy Policy',
  lastUpdated: '11 October 2026',
  blocks: [
    { type: "heading", text: "PERSONAL INFORMATION" },
    { type: "paragraph", text: "SWACHHAM. is the owner of the brand SWACHHAM and of the Swachham mobile application (\"the App\"). The App is used by our customers, by business customers such as hotels, restaurants and spas, and by SWACHHAM.'s own staff." },
    { type: "paragraph", text: "SWACHHAM. respects your privacy. This Privacy Policy explains what information the App collects, why it is collected, who it is shared with, how long it is kept and how you can have it deleted. Please read it carefully. By using the App you agree to the collection and use of your information as described in this Privacy Policy." },
    { type: "heading", text: "WHAT INFORMATION IS, OR MAY BE, COLLECTED FROM YOU?" },
    { type: "paragraph", text: "Depending on how you use the App, SWACHHAM. collects the following information:" },
    { type: "bullet", text: "Account details: your name, mobile number and, if you give it, your email address. Business and staff accounts also have a password, which is stored only in encrypted (hashed) form." },
    { type: "bullet", text: "Addresses: your pickup and delivery addresses, including the location pin you place on the map." },
    { type: "bullet", text: "Business details (business customers): establishment name, contact persons and, if provided, GST number and PAN." },
    { type: "bullet", text: "Orders: the items, quantities, prices, pickup and delivery dates, order status, invoices and payment status." },
    { type: "bullet", text: "Location: your phone's location, as described below under \"WHY IS LOCATION COLLECTED?\"." },
    { type: "bullet", text: "Photos: only the photos you take or choose in the App, such as a photographed laundry list, garment defect photos taken by our staff, a rider's driving licence photo or a profile photo." },
    { type: "bullet", text: "Messages: what you write to the order assistant, and your support tickets, complaints and reviews." },
    { type: "bullet", text: "Device information: a notification token, so we can send you order updates, and a random app-install identifier used to make sure a one-time password (OTP) is used only on the phone that requested it." },
    { type: "paragraph", text: "SWACHHAM. does NOT collect card, bank account or UPI details. Payments are made outside the App, for example from your own UPI app using the QR code on your invoice. The App does not read your contacts, SMS messages, call logs or other files, does not show advertisements and does not use advertising or analytics trackers." },
    { type: "heading", text: "HOW DO WE COLLECT THE INFORMATION?" },
    { type: "paragraph", text: "Most information is given by you when you register, sign in, save an address, place an order, use the order assistant or raise a ticket. Some information comes from your phone, and only after you allow the relevant permission:" },
    { type: "bullet", text: "Location: to check our service area, to place your address pin and, for riders on duty, to assign pickups and deliveries." },
    { type: "bullet", text: "Camera: to scan garment barcodes and to take photos of laundry lists, defects and documents." },
    { type: "bullet", text: "Microphone: only when you tap the microphone to speak an order. Your phone's own speech service turns your voice into text, and only that text is sent to SWACHHAM. The App does not record or store audio." },
    { type: "bullet", text: "Photos: when you choose a picture, Android's photo picker gives the App only the one picture you select. The App cannot see the rest of your gallery." },
    { type: "bullet", text: "Notifications: to tell you about pickups, deliveries and order updates." },
    { type: "paragraph", text: "You can change these permissions at any time in your phone's settings." },
    { type: "heading", text: "HOW IS INFORMATION USED?" },
    { type: "bullet", text: "To provide our laundry services: pickup, processing, quality checks and delivery of your orders." },
    { type: "bullet", text: "To create and manage your account and to sign you in securely with an OTP." },
    { type: "bullet", text: "To send you order updates, order documents, invoices and receipts." },
    { type: "bullet", text: "To answer your questions, tickets and complaints." },
    { type: "bullet", text: "To prevent fraud and misuse, and to keep the App and your account secure." },
    { type: "bullet", text: "To meet our legal, tax (including GST), audit and accounting obligations." },
    { type: "heading", text: "WITH WHOM YOUR INFORMATION WILL BE SHARED?" },
    { type: "paragraph", text: "SWACHHAM. does not sell, rent or trade your personal information, and does not share it for advertising. Information is shared only with service providers that work on our behalf to run the App, and only as much as each task needs:" },
    { type: "bullet", text: "Railway, which hosts our servers and database." },
    { type: "bullet", text: "Google Firebase Cloud Messaging, which delivers notifications to your phone." },
    { type: "bullet", text: "Meta (WhatsApp Business Platform) and our SMS provider, which deliver OTPs and order messages to your mobile number." },
    { type: "bullet", text: "Our email delivery provider, which sends invoices and receipts." },
    { type: "bullet", text: "GST verification services, which check a business GST number." },
    { type: "bullet", text: "Google (Gemini / Cloud Vision), when enabled, which reads the text in a photographed laundry list." },
    { type: "bullet", text: "OpenStreetMap, which shows the map when you place an address pin and receives your device's IP address and the map area requested." },
    { type: "paragraph", text: "SWACHHAM. may also disclose information where required by law, such as to comply with a court order or a lawful request from a government authority, or to investigate fraud or protect the rights and safety of our customers, staff or the public." },
    { type: "heading", text: "WHAT CHOICE ARE AVAILABLE TO YOU REGARDING COLLECTION, USE AND DISTRIBUTION OF YOUR INFORMATION?" },
    { type: "paragraph", text: "You decide which permissions to allow, and you can withdraw them at any time in your phone's settings. Some features need a permission to work. For example, the App cannot confirm that we serve your area without location, and cannot scan barcodes without the camera." },
    { type: "paragraph", text: "To protect against the loss, misuse and alteration of the information under its control, SWACHHAM. has appropriate physical, electronic and managerial procedures in place. All communication between the App and our servers is encrypted (HTTPS). Passwords are stored only in hashed form. OTPs expire, have a limited number of attempts and work only on the phone that requested them. Private files such as licence photos and vehicle documents can be opened only by authorised, signed-in staff. Our servers are accessible only to authorised personnel, and your information is shared with employees on a need-to-know basis. Although SWACHHAM. works to protect your information, no method of transmission over the Internet is completely secure." },
    { type: "heading", text: "WHY IS LOCATION COLLECTED? HOW IS IT USED?" },
    { type: "paragraph", text: "SWACHHAM. currently serves Ratnagiri district. When you open the App, it checks your location once to confirm that you are inside our service area. If location is not allowed, the App cannot confirm this and will not open." },
    { type: "paragraph", text: "When you add an address, you can place a pin on the map so that our rider can find you. That location is saved with the address." },
    { type: "paragraph", text: "Riders (delivery partners) share their location while they are on duty and the App is open. It is used to offer them nearby pickups and to manage deliveries. Location is not shown to other customers." },
    { type: "paragraph", text: "The App does not collect location in the background or when it is closed." },
    { type: "heading", text: "HOW ARE YOUR LOCATION DETAILS COLLECTED?" },
    { type: "paragraph", text: "Your location is collected through your phone's own location services (GPS, Wi-Fi and mobile network), only after you allow the location permission." },
    { type: "heading", text: "HOW CAN YOU CORRECT INACCURACIES IN THE INFORMATION?" },
    { type: "paragraph", text: "You can view and update your profile and addresses in the App. In the event of loss of access details, or for any other correction, you can send an email to: info@swachham.co.in" },
    { type: "heading", text: "POLICY UPDATES" },
    { type: "paragraph", text: "SWACHHAM. may change or update this policy from time to time. The updated policy will be shown in the App with a new effective date, and important changes will be notified in the App." },
    { type: "heading", text: "CONSUMER APP" },
    { type: "subheading", text: "Data retention" },
    { type: "paragraph", text: "SWACHHAM. retains personal information only for as long as necessary to provide services, maintain customer accounts, process orders, comply with legal obligations, resolve disputes, prevent fraud, and enforce our agreements." },
    { type: "paragraph", text: "Customer account information, order history, transaction records, payment records, and operational data are retained while the account remains active, and for such additional period as may be required for regulatory requirements, taxation obligations, audit requirements and legitimate business purposes." },
    { type: "paragraph", text: "When personal information is no longer required for these purposes, it will be permanently deleted, anonymized, or securely destroyed using industry-standard security practices." },
    { type: "subheading", text: "Data deletion" },
    { type: "paragraph", text: "Customers may request deletion of their personal information and account data at any time by contacting our support team at info@swachham.co.in" },
    { type: "paragraph", text: "Upon receiving and verifying a valid deletion request, SWACHHAM. will delete or anonymize the customer's personal information from its active systems." },
    { type: "paragraph", text: "Certain information may be retained where required by applicable law, regulatory obligations, taxation requirements, audit requirements, fraud prevention purposes, dispute resolution processes, or other legitimate legal obligations. Such information will be retained only for the period required and will be securely deleted thereafter." },
    { type: "paragraph", text: "You can also delete your account yourself, without contacting us. In the App, open Profile and choose \"Delete account\". If you no longer have the App installed, use the account deletion page on our website; it asks only for your registered mobile number." },
    { type: "paragraph", text: "Both routes confirm the request before anything is deleted. The website route sends a one-time code to the registered mobile number, and the deletion is carried out only after that code is entered, so that an account cannot be deleted by someone who merely knows the number." },
    { type: "paragraph", text: "When the account is deleted, your name, email address, mobile number, password, profile photograph, saved addresses, cart, notifications and reviews are removed. If you have never placed an order, the account record itself is removed and nothing is kept." },
    { type: "paragraph", text: "If you have placed orders, the records of those orders are kept, because we are required to retain billing and taxation records. Those records are detached from your identity: the personal details on the account are erased, and what remains does not name you." },
    { type: "paragraph", text: "For account deletion or personal data deletion requests, please contact:" },
    { type: "paragraph", text: "Email: info@swachham.co.in" },
    { type: "heading", text: "DELIVERY PARTNER APP:" },
    { type: "subheading", text: "Data usage" },
    { type: "paragraph", text: "The rider, sorting, manager and administrator sections of the App are intended exclusively for authorized delivery partners, employees and operational personnel of SWACHHAM., and are not available to the general public. Staff accounts are created by SWACHHAM." },
    { type: "paragraph", text: "For staff, the App collects employee details, driving licence number and licence photo (riders), assigned vehicle, vehicle documents, and location data while on duty. This is used solely for operational purposes, including order assignment, pickup and delivery management, service quality, customer notifications, fraud prevention and operational accountability." },
    { type: "paragraph", text: "Location information is collected only while the delivery partner is on duty with the App open. It is used to offer nearby pickups, manage delivery progress, give customers accurate order status and support operational management." },
    { type: "subheading", text: "Data retention" },
    { type: "paragraph", text: "Delivery partner information, operational records, delivery history, licence and vehicle records, and location records are retained only for as long as necessary to support business operations, customer service, auditing, compliance requirements, dispute resolution, fraud prevention, and legal obligations." },
    { type: "paragraph", text: "When such information is no longer required for these purposes, it will be permanently deleted, anonymized, or securely destroyed using industry-standard security practices." },
    { type: "heading", text: "CHILDREN" },
    { type: "paragraph", text: "The App is intended for adults (18 years and above). SWACHHAM. does not knowingly collect information from children. If you believe a child has provided us with information, please contact us and we will delete it." },
    { type: "heading", text: "YOUR RIGHTS" },
    { type: "paragraph", text: "You may ask us for a summary of the personal information we hold about you, ask us to correct or delete it, or withdraw your consent, by writing to info@swachham.co.in. We will respond within the time required by applicable Indian law, including the Digital Personal Data Protection Act, 2023." },
    { type: "heading", text: "CONTACT US / GRIEVANCE OFFICER" },
    { type: "paragraph", text: "For any question or complaint about this Privacy Policy or your information, please contact our Grievance Officer at: info@swachham.co.in" },
  ],
};

/**
 * TERMS & CONDITIONS — FOR THE APP.
 *
 * Rewritten on 11 October 2026 from the company's original website Terms,
 * keeping the same section numbers and order. Charges and time limits now
 * state what the app actually does: distance-based delivery charges
 * (deliveryFee.service), the Quick Order rate multiplier, no wallet or
 * cancellation/convenience fees, and the 48-hour ticket window
 * (ticket.service). If any of those rules changes in code, change it here
 * too, then re-run `node web/build-legal-pages.js`.
 */
export const TERMS_AND_CONDITIONS: LegalDocument = {
  title: 'Terms & Conditions',
  lastUpdated: '11 October 2026',
  blocks: [
    { type: "heading", text: "TERMS OF SERVICE" },
    { type: "paragraph", text: "The Swachham mobile application (\"the App\") and the website www.swachham.co.in are owned and operated by SWACHHAM. Throughout these Terms, \"we\", \"us\" and \"our\" refer to SWACHHAM. SWACHHAM. offers the App, including all information, tools and laundry, dry cleaning and linen services available through it (together, the \"Service\"), to you, the user, on condition that you accept all the terms, conditions, policies and notices stated here." },
    { type: "paragraph", text: "By using the App you agree to be bound by these Terms and Conditions (\"Terms of Service\", \"Terms\"), including the Privacy Policy and any other policies referred to here. These Terms apply to all users of the App: customers, business customers and SWACHHAM. staff." },
    { type: "paragraph", text: "Please read these Terms of Service carefully before using the App. If you do not agree to all the terms and conditions of this agreement, please do not use the App or the Service." },
    { type: "paragraph", text: "Business customers (such as hotels, restaurants and spas) may also have a separate written agreement or agreed price list with SWACHHAM. Where that agreement differs from these Terms, the written agreement applies." },
    { type: "paragraph", text: "Any new features or tools added to the App are also subject to these Terms. You can read the current version of the Terms at any time in the App. Your continued use of the App after a change is published means you accept the change." },
    { type: "heading", text: "SECTION 1 APP USAGE TERMS" },
    { type: "paragraph", text: "By agreeing to these Terms of Service, you confirm that you are at least 18 years of age. You may not use the App or the Service for any illegal or unauthorised purpose, and in using the Service you must not violate any law in your jurisdiction (including but not limited to copyright laws). You must not transmit any worms or viruses or any code of a destructive nature." },
    { type: "paragraph", text: "The App, its design, text, graphics, logos and the SWACHHAM brand belong to SWACHHAM. You may use the App only for your own use of the Service. You may not copy, modify, reverse-engineer, resell or distribute the App or any part of it, or pass off any of its content as your own, without SWACHHAM.'s prior written consent." },
    { type: "paragraph", text: "SWACHHAM. reserves the right to suspend or terminate the access of any user in its sole discretion, including users who do not observe these Terms or who infringe or otherwise violate the rights of others. You are prohibited from posting or transmitting to SWACHHAM. through the App any material that is unlawful, obscene, pornographic, libellous, defamatory, threatening, or otherwise inappropriate." },
    { type: "heading", text: "SECTION 2 GENERAL CONDITIONS" },
    { type: "paragraph", text: "We reserve the right to refuse service to anyone for any lawful reason at any time. Communication between the App and our servers is encrypted." },
    { type: "paragraph", text: "You agree not to reproduce, duplicate, copy, sell, resell or exploit any portion of the Service, use of the Service, or access to the Service, without express written permission from us." },
    { type: "paragraph", text: "SWACHHAM. strives to provide the best quality service to its valuable customers. All the dry cleaning & laundry services provided by us in India are based on standard practices followed by us. The services offered and techniques used have been tested and adjusted to ensure optimum cleaning and safety of your everyday clothing in addition to special fabrics & garments. In the event of damage to, or loss of, an article for which we take responsibility, the maximum compensation is limited to 3 times the service price, subject to a maximum of Rs 500 per garment. The garment for which the compensation is made shall be retained by the company." },
    { type: "paragraph", text: "After the pickup is done, the App will show the quantity picked up by the delivery person, and this is the final quantity we acknowledge as given by the customer. We are responsible for any difference between the quantity shown in the App after pickup and the quantity delivered." },
    { type: "paragraph", text: "All garments received by us are photographed and inspected to check for stains and damages. We will share the details with the customer and process the garment only with the customer's consent." },
    { type: "paragraph", text: "In spite of the simple professional control carried out at the time of the reception of the articles, we cannot be held responsible for damage due to non-identifiable properties or undetectable defects such as: insufficient resistance of fabrics or the seams, bad reaction of the colours or the prints, presence of a pen in the lining, earlier defects, deterioration of the buttons, loops, zippers, shoulder pads, ornaments, etc., or if the care label is incorrect. Responsibility for shrinkage or change of colours within the usual tolerances is excluded. The company aims to provide the best quality of cleaning available as per its standard methods; however, it does not guarantee the removal of all stains on an article. Stain removal is a very complicated process and we do not guarantee stain removal in any case. Whenever possible, the company will notify the customer of stains and issues that cannot be resolved due to possible further damage to the fabric. The need for a particular treatment must be pointed out, especially for delicate textiles or easily recognisable stains which require special treatment. The care symbols and care instructions on the garment's label determine how the textile is cleaned." },
    { type: "paragraph", text: "We commit ourselves to clean and provide additional services according to professional methods. Your entrusted articles will be treated with the greatest care and respect for the environment. We welcome your feedback at all times and will incorporate it into our system for continuous improvement where possible." },
    { type: "paragraph", text: "The article(s) will be delivered as per the delivery slot shown for your order in the App. Swachham will make 2 attempts to deliver the order. If delivery fails because the customer is not available at the designated address, Swachham cannot be held liable for loss of article(s) if the customer fails to take delivery of the articles even after 2 attempts." },
    { type: "paragraph", text: "Please count your items at the time of delivery, in front of the delivery person, and point out any shortfall then. Any complaint relating to the quality of service, a missing item or a rewash must be made without delay, and at the latest within 48 hours after delivery. Business customers can raise a ticket in the App (Quality Issue, Missing Item or Rewash Request within 48 hours of delivery; Invoice Issue at any time). Other customers can write to info@swachham.co.in." },
    { type: "paragraph", text: "Complaints are carefully examined by our customer service and will be answered with an explanation." },
    { type: "paragraph", text: "These Terms are subject to the laws of India and the jurisdiction of the courts at Dapoli only." },
    { type: "paragraph", text: "All taxes and levies (including GST) apply as per law." },
    { type: "paragraph", text: "We are not liable for any articles such as pen drives, keys, wallets, or other such items left in the clothes given. We will try our best to return them; however, we do not guarantee them." },
    { type: "paragraph", text: "The headings used in this agreement are included for convenience only and will not limit or otherwise affect these terms." },
    { type: "heading", text: "SECTION 3 ACCURACY, COMPLETENESS AND TIMELINESS OF INFORMATION" },
    { type: "paragraph", text: "We try to keep the information in the App accurate, complete and current. General information in the App is provided for your reference only, and we reserve the right to change it at any time. The prices, charges and order details shown to you when you confirm an order are the ones that apply to that order." },
    { type: "heading", text: "SECTION 4 MODIFICATIONS TO THE SERVICE AND PRICES" },
    { type: "paragraph", text: "Prices for our services may change from time to time. The price that applies to an order is the price shown in the App when you confirm that order. We reserve the right to modify or discontinue the Service (or any part or content of it) at any time. We shall not be liable to you or to any third party for any modification, price change, suspension or discontinuance of the Service." },
    { type: "heading", text: "SECTION 5 PRODUCTS OR SERVICES" },
    { type: "paragraph", text: "The Service is available only in the areas we serve, currently Ratnagiri district. The App checks your location to confirm this before it opens. We reserve the right, but are not obligated, to limit our services to any person, geographic region or jurisdiction, and to limit the quantities of any services we offer. We may exercise this right on a case-by-case basis. All descriptions of services and pricing are subject to change at any time, at our sole discretion. We reserve the right to discontinue any service at any time." },
    { type: "heading", text: "SECTION 6 OPTIONAL TOOLS" },
    { type: "paragraph", text: "The App may use or link to third-party tools and services, such as maps, your phone's speech service for voice ordering, WhatsApp or your UPI payment app. You acknowledge and agree that we provide access to such tools \"as is\" and \"as available\", without any warranties, representations or conditions of any kind and without any endorsement. We shall have no liability whatsoever arising from or relating to your use of optional third-party tools." },
    { type: "paragraph", text: "Any use by you of optional tools offered through the App is entirely at your own risk and discretion, and you should make sure that you are familiar with and approve of the terms on which those tools are provided by the relevant third-party provider(s). We may also, in the future, offer new services and/or features through the App. Such new features and/or services shall also be subject to these Terms of Service." },
    { type: "heading", text: "SECTION 7 THIRD-PARTY LINKS" },
    { type: "paragraph", text: "Certain content and services available through the App may include materials from third parties, or links to third-party apps and websites that are not affiliated with us. We are not responsible for examining or evaluating their content or accuracy, and we do not warrant and will not have any liability or responsibility for any third-party materials, apps or websites, or for any other materials, products, or services of third parties." },
    { type: "paragraph", text: "We are not liable for any harm or damages related to the purchase or use of goods, services, resources, content, or any other transactions made in connection with any third-party apps or websites. Please review the third party's policies and practices carefully and make sure you understand them before you engage in any transaction. Complaints, claims, concerns, or questions regarding third-party products should be directed to the third party." },
    { type: "heading", text: "SECTION 8 USER COMMENTS, FEEDBACK AND OTHER SUBMISSIONS" },
    { type: "paragraph", text: "If you send us creative ideas, suggestions, proposals, plans, reviews or other materials, whether in the App, by email or otherwise (collectively, 'comments'), you agree that we may, at any time, without restriction, edit, copy, publish, distribute, translate and otherwise use in any medium any comments that you forward to us. We are and shall be under no obligation (1) to maintain any comments in confidence; (2) to pay compensation for any comments; or (3) to respond to any comments. This does not affect how we handle your complaints and tickets, which are answered as described in Section 2." },
    { type: "paragraph", text: "We may, but have no obligation to, monitor, edit or remove content that we determine in our sole discretion is unlawful, offensive, threatening, libellous, defamatory, pornographic, obscene or otherwise objectionable, or that violates any party's intellectual property or these Terms of Service." },
    { type: "paragraph", text: "You agree that your comments will not violate any right of any third party, including copyright, trademark, privacy, personality or other personal or proprietary right. You further agree that your comments will not contain libellous or otherwise unlawful, abusive or obscene material, or contain any computer virus or other malware that could in any way affect the operation of the Service. You may not use a false mobile number or email address, pretend to be someone other than yourself, or otherwise mislead us or third parties as to the origin of any comments. You are solely responsible for any comments you make and their accuracy. We take no responsibility and assume no liability for any comments posted by you or any third party." },
    { type: "heading", text: "SECTION 9 PERSONAL INFORMATION" },
    { type: "paragraph", text: "Your submission of personal information through the App is governed by our Privacy Policy, available in the App under Profile > Privacy Policy." },
    { type: "heading", text: "SECTION 10 ERRORS, INACCURACIES AND OMISSIONS" },
    { type: "paragraph", text: "Occasionally there may be information in the App that contains typographical errors, inaccuracies or omissions relating to service descriptions, pricing, promotions, offers, delivery charges, pickup and delivery times and availability. We reserve the right to correct any errors, inaccuracies or omissions, and to change or update information or cancel orders if any information in the Service is inaccurate at any time. If an order is affected, we will inform you." },
    { type: "paragraph", text: "Pickup and delivery are carried out in the slots shown for your order in the App. In exceptional situations we may suspend our laundry services or cancel services due to unforeseen circumstances or events, and we will inform you as soon as possible." },
    { type: "heading", text: "SECTION 11 PROHIBITED USES" },
    { type: "paragraph", text: "In addition to the other prohibitions in these Terms of Service, you are prohibited from using the App or its content: (a) for any unlawful purpose; (b) to solicit others to perform or participate in any unlawful acts; (c) to violate any central, state or local laws, rules or regulations; (d) to infringe upon or violate our intellectual property rights or the intellectual property rights of others; (e) to harass, abuse, insult, harm, defame, slander, disparage, intimidate, or discriminate based on gender, sexual orientation, religion, ethnicity, race, age, national origin, or disability; (f) to submit false or misleading information; (g) to upload or transmit viruses or any other type of malicious code that will or may affect the functionality or operation of the Service, other apps or websites, or the Internet; (h) to collect or track the personal information of others; (i) to spam, phish, pharm, pretext, spider, crawl, or scrape; (j) for any obscene or immoral purpose; or (k) to interfere with or circumvent the security features of the Service. We reserve the right to terminate your use of the Service for violating any of the prohibited uses." },
    { type: "heading", text: "SECTION 12 DISCLAIMER OF WARRANTIES; LIMITATION OF LIABILITY" },
    { type: "paragraph", text: "In exceptional situations we may suspend our laundry services for a period of time, or cancel services, due to unforeseen circumstances or events (natural or otherwise) outside our control." },
    { type: "paragraph", text: "Except as expressly stated in these Terms (including the compensation set out in Sections 2 and 19), the App and the Service are provided 'as is' and 'as available', without any representation, warranties or conditions of any kind, either express or implied, to the extent permitted by law." },
    { type: "paragraph", text: "To the maximum extent permitted by law, in no case shall SWACHHAM., our directors, officers, employees, affiliates, agents, contractors, interns, suppliers, service providers or licensors be liable for any indirect, incidental, punitive, special, or consequential damages of any kind, including, without limitation, lost profits, lost revenue, lost savings, loss of data or replacement costs, whether based in contract, tort (including negligence), strict liability or otherwise, arising from your use of the App or the Service. Our liability for damage to or loss of garments is as set out in Sections 2 and 19. Nothing in these Terms limits any right you have under applicable consumer protection law." },
    { type: "heading", text: "SECTION 13 INDEMNIFICATION" },
    { type: "paragraph", text: "You agree to indemnify, defend and hold harmless SWACHHAM. and our parent, subsidiaries, affiliates, partners, officers, directors, agents, contractors, licensors, service providers, subcontractors, suppliers, interns and employees from any claim or demand, including reasonable legal fees, made by any third party due to or arising out of your breach of these Terms of Service or the documents they incorporate by reference, or your violation of any law or the rights of a third party." },
    { type: "heading", text: "SECTION 14 SEVERABILITY" },
    { type: "paragraph", text: "If any provision of these Terms of Service is determined to be unlawful, void or unenforceable, that provision shall nonetheless be enforceable to the fullest extent permitted by applicable law, and the unenforceable portion shall be deemed to be severed from these Terms of Service. Such a determination shall not affect the validity and enforceability of any other remaining provisions." },
    { type: "heading", text: "SECTION 15 TERMINATION" },
    { type: "paragraph", text: "The obligations and liabilities of the parties incurred prior to the termination date shall survive the termination of this agreement for all purposes." },
    { type: "paragraph", text: "These Terms of Service are effective unless and until terminated by either you or us. You may terminate them at any time by deleting your account in the App (Profile > Delete account), by using the account deletion page on our website, or by telling us that you no longer wish to use our Services." },
    { type: "paragraph", text: "If in our sole judgment you fail, or we suspect that you have failed, to comply with any term or provision of these Terms of Service, we may terminate this agreement at any time, and you will remain liable for all amounts due up to and including the date of termination; and/or we may deny you access to our Services (or any part thereof)." },
    { type: "heading", text: "SECTION 16 ENTIRE AGREEMENT" },
    { type: "paragraph", text: "Our failure to exercise or enforce any right or provision of these Terms of Service shall not constitute a waiver of that right or provision. These Terms of Service, the Privacy Policy and any written agreement under which we provide services to a business customer constitute the entire agreement and understanding between you and us and govern your use of the Service, superseding any prior agreements, communications and proposals, whether oral or written, between you and us (including any prior versions of the Terms of Service)." },
    { type: "paragraph", text: "Any ambiguities in the interpretation of these Terms of Service shall not be construed against the drafting party." },
    { type: "heading", text: "SECTION 17 GOVERNING LAW" },
    { type: "paragraph", text: "These Terms of Service and any separate agreements under which we provide you Services shall be governed by and construed in accordance with the laws of India, and the courts at Dapoli shall have exclusive jurisdiction." },
    { type: "heading", text: "SECTION 18 CHANGES TO TERMS OF SERVICE" },
    { type: "paragraph", text: "You can read the current version of the Terms of Service at any time in the App. We reserve the right to update, change or replace any part of these Terms of Service by publishing the updated Terms in the App, with a new \"Last updated\" date. Important changes will be notified in the App. Your continued use of the App or the Service after a change is published constitutes acceptance of that change." },
    { type: "heading", text: "SECTION 19 TERMS FOR USING OUR SERVICE" },
    { type: "paragraph", text: "Clothes need to be counted at the time of delivery in front of the delivery person, and any discrepancy should be pointed out at that time and reported within 48 hours of delivery at the latest." },
    { type: "paragraph", text: "Clothes will be handed over to security, a friend or a neighbour when the customer is not available, only when the customer gives written confirmation by email, SMS or WhatsApp." },
    { type: "paragraph", text: "The company will need a minimum of 2 days after the day of a complaint to give an update on the issues raised." },
    { type: "paragraph", text: "The company tries to deliver clothes on time, but sometimes, due to unforeseeable circumstances, there might be a delay in delivery." },
    { type: "paragraph", text: "Some stains are very tough and are not covered under this service agreement. If such stains do not come out, we will not be held responsible." },
    { type: "paragraph", text: "In case of damage to a cloth, the damage should be reported to the company within 48 hours of delivery." },
    { type: "paragraph", text: "In case of damage to a cloth, the company will try to rectify the damage. If that is not possible, 3 times the amount of the service availed will be reimbursed, subject to the maximum set out in Section 2." },
    { type: "paragraph", text: "We take special care in handling all types of clothes. However, due to their nature, some clothes will bleed colours on their own. In such cases, the company will not be liable for any loss. The company is not responsible if the customer forgets something in the clothes and it gets damaged and/or misplaced." },
    { type: "paragraph", text: "It is a strict policy of the company not to process damaged, torn, or stained clothes. They will be processed only on special request and with the customer's written approval (by email, SMS or WhatsApp)." },
    { type: "heading", text: "SECTION 20 REFUND POLICY" },
    { type: "paragraph", text: "Swachham may provide a partial or full refund in some cases. We may also provide a complimentary rewash in some cases. The final decision rests with Swachham management." },
    { type: "heading", text: "SECTION 21 CANCELLATION AND RESCHEDULING POLICY" },
    { type: "paragraph", text: "Customers can cancel an order in the App as long as the App shows the Cancel option for that order, which is before we start processing it. No cancellation fee is charged. After that, the order cannot be cancelled in the App; please contact us." },
    { type: "paragraph", text: "To change a pickup or delivery time, please contact us before the scheduled pickup or delivery. No rescheduling fee is charged." },
    { type: "heading", text: "SECTION 22 CONVENIENCE FEES AND QUICK ORDER" },
    { type: "paragraph", text: "No convenience fee is charged for placing an order through the App." },
    { type: "paragraph", text: "A Quick Order is processed with priority and is charged at a higher rate than a Standard Order, as a multiple of the standard rate. The App shows that rate before you confirm a Quick Order." },
    { type: "heading", text: "SECTION 23 DELIVERY CHARGES" },
    { type: "paragraph", text: "For customer orders, delivery charges depend on the distance from our laundry to your pickup address:" },
    { type: "bullet", text: "Up to 10 km: free." },
    { type: "bullet", text: "More than 10 km: Rs 7 for every kilometre, or part of a kilometre, beyond the first 10 km." },
    { type: "paragraph", text: "The distance is measured in a straight line from our laundry to the address. The delivery charge for your order is shown in the App before you confirm it. Business customers are charged as per their agreed price list or written agreement." },
    { type: "heading", text: "SECTION 24 CONTACT INFORMATION" },
    { type: "paragraph", text: "Questions about these Terms of Service, and any complaint or grievance, should be sent to our Grievance Officer at info@swachham.co.in" },
    { type: "heading", text: "PRIVACY:" },
    { type: "paragraph", text: "How SWACHHAM. collects, uses and protects your information when you use the App is set out in our Privacy Policy, available in the App under Profile > Privacy Policy." },
    { type: "heading", text: "PROMOTIONS, OFFERS, DISCOUNTS AND COUPONS" },
    { type: "bullet", text: "Promotions, offers, discounts and coupons are valid for a limited time only. SWACHHAM. (owner of the brand referred to here as \"SWACHHAM\") reserves the right to modify or cancel coupons at any time." },
    { type: "bullet", text: "A promotion, offer, discount or coupon applies only to the qualifying items, services or order value stated with it. If your order does not meet those conditions while it is in effect, the discount will not apply." },
    { type: "bullet", text: "The promotion, offer, discount or coupon is not valid until it is applied to a qualifying order." },
    { type: "bullet", text: "Promotions, offers, discounts and coupons may only be used in the SWACHHAM App or on the SWACHHAM website swachham.co.in, for services offered by SWACHHAM." },
    { type: "bullet", text: "Only one coupon may be used per order." },
    { type: "bullet", text: "Promotions, offers, discounts and coupons may not be combined with other discounts or promotional rebates." },
    { type: "bullet", text: "The maximum discount applicable on a coupon is INR 2,000." },
  ],
};

/** The documents the legal screen can render, addressed by route param. */
export const LEGAL_DOCUMENTS = {
  privacy: PRIVACY_POLICY,
  terms: TERMS_AND_CONDITIONS,
} as const;

export type LegalDocumentKey = keyof typeof LEGAL_DOCUMENTS;
