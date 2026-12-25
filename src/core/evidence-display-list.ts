/**
 * The evidence displays that Kleros reviewed, each as toIpfsPath gives its address: a CID and a file inside it. For
 * any contract, they load by themselves, keep the file server's origin and open links in a new tab. Every other
 * display loads at the juror's press and runs its scripts, nothing more. The list changes only with a reviewed commit.
 *
 * To add a page: get its directory from an IPFS node by its CID (`ipfs get <CID>`), which checks every block, never
 * from a gateway. Read the page and each script it loads as text, without opening it: what it shows, where its links
 * lead, which addresses it reads. Any contract may name a listed page, so judge it with a contract and a case file
 * written by a stranger. A page stays off the list if it opens another page by itself, in its own place or in a frame,
 * or if any of its links opens in the frame itself, wherever the address comes from, because the frame keeps its
 * permissions for the page it goes to next. It also stays off if text of a case or the chain can make it load a script.
 * List the page's file, never its directory: the file server redirects a directory's address and drops the parameters.
 */
export const REVIEWED_DISPLAYS: readonly string[] = [
  // Curate: one link, View Submission
  "QmNhJXtMrxeJu4fpchPruGrL93bm2M4VmDZ8pj4x6FqnHJ/index.html",
  "QmQjJio59WkrQDzPC5kSP3EiGaqrWxjGfkvhmD2mWwm41M/index.html",
  // Older Curate lists: the item with its fields, and a link to the submission
  "QmWXZ8Pf4rLb5AtG4ox8J6U7Ryd8HAsomfWfqEypqn9Dt3/index.html",
  "QmZie9SUPrpcoheLmqG6yde7kPDEDrNTdKLh7DjjxcrFEN/index.html",
  "QmWYu43qp5VTH9LFaUfFv7qDRfkSr7ZLNXZNxYqdpww3ts/index.html",
  // The old token list: the token, and a link to the submission
  "QmYs17mAJTaQwYeXNTb6n4idoQXmRcAjREeUdjJShNSeKh/index.html",
  // The old badge lists: the badge and its token, and links to the submission and the criteria
  "QmaP1GLa7tnoRXGzyyJste2zk7VcZaVUG637sL7EZ8pqq4/index.html",
  // Proof of Humanity V2: one link, View Submission on Proof of Humanity
  "QmRwGZ7SGVpdaZye2wUY3dkJSCoBo5iCzL3SrGhkCMUWn9/index.html",
  // Proof of Humanity v1: the same link; reads the chain through a browser wallet only
  "QmSL8d82dMhcThwERWaF4LtmCa4hgV7TyPjAo4fKCzPVkv/index.html",
  "QmPZDX5PkmysHFU86mq1AwQJTNvLfcUSJ8igo2Jxi2JG3N/index.html",
  // Yubiai: one link to the deal
  "QmQnxQ1MJN1K6ctQWxsHCb4PLn5p59x5axhkzX35iVZ6hP/index.html",
  // Realitio, 2020: the question; stops without its own storage
  "QmQTnGNbRFpsS8zevPZTZA2ZioBKWM6u1HVCf9vLWkRuEH/index.html",
  "QmTq9ZWvSnMQ7zQqtHotRHoERvK1XPJkkHJAtco6Gr8TBL/index.html",
  "QmSLMwMVBGJYyfB2C8vMSbB13TETbHbVVgVhmAeKokSziA/index.html",
  // Reality.eth: the question, and a link to it
  "QmWCmzMB4zbzii8HV9HFGa8Evgt5i63GyveJtw2umxRrcX/reality-evidence-display-4/index.html",
  "QmRC88ynHMxnQ1kbgd7BCV8gCawqYTXGQAGRk9RzRUQhyg/index.html",
  "QmNqQ7kfZ7wfxCgAZfmTNxzwdi79xb8AxPowYbLoTcUnbt/index.html",
  "QmaxaMXysxeDrm55Mu3cj3iqNppFuLspgoUsP9Fx4zhFsP/index.html",
  "QmdQA9jdShLExTq86nz8eUWtxpacoYnk9F2tm63UnyLCsC/index.html",
  "QmUeUnc1VE99vkej7ViA1LbSjzydvuBP1iai9hYtA97bn4/index.html",
  "QmVx8iN7amYgKQ8qC7j6dzFZhJJ9aqf4B81tQrtdbkMvPB/index.html",
  "Qmc6ptmVbihmBXiYzryME9HNEezJf6ndw8ZrYo2qz72gto/index.html",
  "Qmacx3RzVgVE54FfQnRbAotwjqPFZGhn5rEVP5GEJD2tAw/index.html",
  // Reality.eth: the question with its description, and a link to it
  "QmdQA1DdZ3bFUGaeoYdqG1ARbbCER5pn9155BrtdHmM6dF/index.html",
  "QmYxz3D7h7gHPApqkWH3y59WqUxS4sWDmw6LsqUSaS4zPF/index.html",
  "QmUnAh3VPqEQL8t2qWAUNRKqeVQkBpknkvJLBqnZRwxmXs/index.html",
];
